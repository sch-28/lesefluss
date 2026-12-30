import { type SyncBookmark, wordPos } from "@lesefluss/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../../test/render";
import type { BackupArchive } from "../../backup/archive-client";
import type { Highlight } from "../schema";
import { createTestDb } from "./test-db";

const { db, raw, close } = createTestDb();
vi.mock("../index", () => ({
	get db() {
		return db;
	},
	writeTransaction: vi.fn(),
}));
const schedulePush = vi.hoisted(() => vi.fn());
vi.mock("../../sync", async (importOriginal) => ({
	...(await importOriginal<object>()),
	scheduleSyncPush: schedulePush,
}));
type Toast = { message: string; undo: () => void };
const toasts = vi.hoisted(() => [] as Toast[]);
vi.mock("../../../components/toast", () => ({
	toast: {
		success: (message: string, opts: { action: { onClick: () => void } }) =>
			toasts.push({ message, undo: opts.action.onClick }),
		error: (message: string) => toasts.push({ message, undo: () => {} }),
	},
}));

const { bookmarkHooks } = await import("../hooks/use-bookmarks");
const { highlightHooks } = await import("../hooks/use-highlights");
const { collectionHooks } = await import("../hooks/use-collections");
const { commitRemovals, REMOVAL_UNDO_MS } = await import("../hooks/undoable-removal");
const { bookmarkToSync, buildBookmarkMerge } = await import("../../sync/bookmark-sync");
const { buildCollectionEntryMerge, collectionEntryToSync } = await import(
	"../../sync/collection-sync"
);
const { finishDeletes, noteDeletes } = await import("../unfinished-deletes");
const { writeBackup } = await import("../../backup/write-backup");
const { exportHighlights } = await import("../../export");
const { queries } = await import("../queries");
const marks = await import("../queries/bookmarks");
const highlights = await import("../queries/highlights");
const collections = await import("../queries/collections");
const entries = await import("../queries/collection-entries");

const BOOK = "aaaaaaaa";
const highlight: Highlight = {
	id: "h1",
	bookId: BOOK,
	startWord: wordPos(10),
	startCharInWord: 0,
	endWord: wordPos(14),
	endCharInWord: 0,
	color: "blue",
	note: "Why the door?",
	text: "the door stood open",
	createdAt: 1,
	updatedAt: 1,
};

function useAll() {
	return {
		marks: bookmarkHooks.useBookmarks(BOOK).data ?? [],
		highlights: highlightHooks.useHighlights(BOOK).data ?? [],
		toggle: bookmarkHooks.useToggleBookmark(),
		deleteMark: bookmarkHooks.useDeleteBookmark(),
		deleteHighlight: highlightHooks.useDeleteHighlight(),
		removeFrom: collectionHooks.useRemoveFromCollection(),
	};
}
let shown: ReturnType<typeof useAll>;
let view: Rendered;
let client: QueryClient;
function Probe() {
	shown = useAll();
	return null;
}

const settle = () => act(() => vi.advanceTimersByTimeAsync(20));
const endWindow = () => act(() => vi.advanceTimersByTimeAsync(REMOVAL_UNDO_MS));
const run = async (fn: () => void) => {
	await act(async () => fn());
	await settle();
};
const undo = () => run(() => toasts.at(-1)?.undo());
const tombstoneOf = (b: SyncBookmark): SyncBookmark => ({ ...b, deleted: true, updatedAt: 9e12 });

beforeEach(async () => {
	raw.exec(
		"DELETE FROM highlights; DELETE FROM bookmarks; DELETE FROM collection_entries; DELETE FROM collection_books; DELETE FROM collections; DELETE FROM books;",
	);
	for (const id of [BOOK, "bbbbbbbb", "cccccccc"])
		raw
			.prepare(
				"INSERT INTO books (id, title, file_format, size, word_position, word_count, is_active, added_at, deleted) VALUES (?, ?, 'epub', 1, 0, 1000, 0, 0, 0)",
			)
			.run(id, id);
	toasts.length = 0;
	localStorage.clear();
	schedulePush.mockClear();
	vi.useFakeTimers();
	client = new QueryClient();
	view = await render(
		<QueryClientProvider client={client}>
			<Probe />
		</QueryClientProvider>,
	);
});
afterEach(async () => {
	await commitRemovals();
	await view.unmount();
	vi.useRealTimers();
});
afterAll(close);

describe("a highlight deleted in the reader (LESE-432.8 ac-1, ac-4)", () => {
	beforeEach(async () => {
		await highlights.addHighlight(highlight);
		await run(() => void client.invalidateQueries());
	});
	const remove = () =>
		run(() => shown.deleteHighlight({ id: "h1", bookId: BOOK, hasNote: !!highlight.note }));

	it("goes from the list at once, and Undo leaves the stored row untouched and nothing to push", async () => {
		expect(shown.highlights).toEqual([highlight]);
		await remove();
		expect(toasts.at(-1)?.message).toBe("Highlight and note deleted");
		expect(shown.highlights).toEqual([]);
		expect(await highlights.getAllHighlights()).toEqual([highlight]);
		await undo();
		expect(shown.highlights).toEqual([highlight]);
		await endWindow();
		expect(await highlights.getAllHighlights()).toEqual([highlight]);
		expect(schedulePush).not.toHaveBeenCalled();
	});

	it("is deleted and pushed once the window ends", async () => {
		await remove();
		await endWindow();
		expect(await highlights.getAllHighlights()).toEqual([]);
		expect(schedulePush.mock.calls).toEqual([[0]]);
	});

	it("a delete that failed keeps the highlight, and Undo adds no second one", async () => {
		raw.exec(
			"CREATE TRIGGER no_delete BEFORE DELETE ON highlights BEGIN SELECT RAISE(ABORT, 'busy'); END",
		);
		await remove();
		await act(() => commitRemovals());
		expect(toasts.map((t) => t.message)).toEqual([
			"Highlight and note deleted",
			"Couldn't delete it",
		]);
		await run(() => toasts[0]?.undo());
		raw.exec("DROP TRIGGER no_delete");
		expect(await highlights.getAllHighlights()).toEqual([highlight]);
		expect(shown.highlights).toEqual([highlight]);
	});

	it("is not in a backup or an export made while its Undo is still offered", async () => {
		const files = new Map<string, unknown>();
		const archive = {
			bytesWritten: 0,
			add: async (name: string, file: { value: unknown }) => {
				files.set(name, file.value);
			},
		} as unknown as BackupArchive;
		await remove();
		const backup = writeBackup(archive, { appVersion: "1.0.0", now: new Date(0) });
		await settle();
		await backup;
		expect(files.get("data/highlights.json")).toEqual([]);

		await undo();
		expect(await highlights.getAllHighlights()).toHaveLength(1);
		await run(() =>
			shown.deleteHighlight({ id: shown.highlights[0].id, bookId: BOOK, hasNote: true }),
		);
		await act(() =>
			expect(exportHighlights({ format: "csv", scope: { type: "all" } })).rejects.toThrow(
				"No highlights to export",
			),
		);
	});

	it("is deleted when the app is hidden, and a later Undo brings it back under a new id", async () => {
		await remove();
		const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
		await run(() => document.dispatchEvent(new Event("visibilitychange")));
		visibility.mockRestore();
		expect(await highlights.getAllHighlights()).toEqual([]);
		await undo();
		const [back] = await highlights.getAllHighlights();
		expect(back).toMatchObject({
			...highlight,
			id: expect.any(String),
			updatedAt: expect.any(Number),
		});
		expect(back?.id).not.toBe("h1");
		expect(shown.highlights.map((h) => h.id)).toEqual([back?.id]);
	});
});

describe("a bookmark deleted in the reader (LESE-432.8 ac-2, ac-4)", () => {
	const add = async (word: number, label: string | null = null) => {
		const row = await marks.addBookmark({ bookId: BOOK, word: wordPos(word), label }, 5);
		await settle();
		return row;
	};

	it("Undo leaves no tombstone, from the list and from the ribbon", async () => {
		const row = await add(42, "Dinner scene");
		await run(() => shown.deleteMark({ id: row.id, bookId: BOOK }));
		expect(toasts.at(-1)?.message).toBe("Bookmark deleted");
		expect(shown.marks).toEqual([]);
		await undo();
		await run(() => shown.toggle.mutate({ bookId: BOOK, from: wordPos(40), to: wordPos(300) }));
		expect(shown.marks).toEqual([]);
		await undo();
		await endWindow();
		expect(await marks.getAllBookmarksForSync()).toEqual([row]);
	});

	it("an Undo after the delete was written survives the server's tombstone", async () => {
		const row = await add(42, "Dinner scene");
		await run(() => shown.deleteMark({ id: row.id, bookId: BOOK }));
		await act(() => commitRemovals());
		await undo();
		const local = await marks.getAllBookmarksForSync();
		const merge = buildBookmarkMerge(local, [tombstoneOf(bookmarkToSync(row))], new Set([BOOK]));
		await marks.hardDeleteBookmarks(merge.deletes);
		expect(await marks.getBookmarksByBook(BOOK)).toEqual([
			expect.objectContaining({ word: 42, label: "Dinner scene", deleted: false }),
		]);
	});

	it("the ribbon adds one while the page's last one waits for its delete, and leaves others alone", async () => {
		await add(10);
		await add(500);
		const toggle = () =>
			run(() => shown.toggle.mutate({ bookId: BOOK, from: wordPos(42), to: wordPos(300) }));
		await toggle();
		expect(shown.marks.map((b) => b.word)).toEqual([10, 42, 500]);
		await toggle();
		expect(shown.marks.map((b) => b.word)).toEqual([10, 500]);
		const removed = toasts.at(-1);
		await toggle();
		expect(shown.marks.map((b) => b.word)).toEqual([10, 42, 500]);
		await run(() => removed?.undo());
		expect(
			shown.marks.map((b) => b.word),
			"no second one at the same word",
		).toEqual([10, 42, 500]);
	});
});

describe("a page that closes while Undo is offered has time for one statement", () => {
	it.each([
		"getHighlightsByBook",
		"getBookmarksByBook",
	] as const)("writes the delete without waiting for %s", async (read) => {
		await highlights.addHighlight(highlight);
		const mark = await marks.addBookmark({ bookId: BOOK, word: wordPos(42), label: null }, 5);
		const reads = vi.spyOn(queries, read).mockReturnValue(new Promise<never>(() => {}));
		if (read === "getHighlightsByBook")
			await run(() => shown.deleteHighlight({ id: "h1", bookId: BOOK, hasNote: true }));
		else await run(() => shown.deleteMark({ id: mark.id, bookId: BOOK }));
		void commitRemovals();
		await settle();
		expect(await highlights.getAllHighlights()).toHaveLength(
			read === "getHighlightsByBook" ? 0 : 1,
		);
		expect(await marks.getBookmarksByBook(BOOK)).toHaveLength(
			read === "getBookmarksByBook" ? 0 : 1,
		);
		reads.mockRestore();
	});

	it("finishes at the next start every delete it did not get to, and keeps the rest", async () => {
		for (const id of ["h1", "h2", "h3"]) await highlights.addHighlight({ ...highlight, id });
		const [a, b, kept] = await Promise.all(
			[42, 50, 60].map((word) => marks.addBookmark({ bookId: BOOK, word: wordPos(word) }, 5)),
		);
		const closing = (["deleteHighlight", "deleteBookmark"] as const).map((name) =>
			vi.spyOn(queries, name).mockReturnValue(new Promise<never>(() => {})),
		);
		for (const id of ["h1", "h2"])
			await run(() => shown.deleteHighlight({ id, bookId: BOOK, hasNote: true }));
		for (const { id } of [a, b]) await run(() => shown.deleteMark({ id, bookId: BOOK }));
		void commitRemovals();
		for (const spy of closing) spy.mockRestore();
		expect(await highlights.getAllHighlights()).toHaveLength(3);

		await finishDeletes();
		expect((await highlights.getAllHighlights()).map((h) => h.id)).toEqual(["h3"]);
		expect((await marks.getBookmarksByBook(BOOK)).map((m) => m.id)).toEqual([kept.id]);
		expect(localStorage).toHaveLength(0);
	});

	it("leaves nothing to finish after an Undo or a delete that went through", async () => {
		await highlights.addHighlight(highlight);
		await run(() => shown.deleteHighlight({ id: "h1", bookId: BOOK, hasNote: true }));
		await undo();
		await finishDeletes();
		expect(await highlights.getAllHighlights()).toHaveLength(1);
		await run(() => shown.deleteHighlight({ id: "h1", bookId: BOOK, hasNote: true }));
		await endWindow();
		expect(localStorage).toHaveLength(0);
	});

	it("forgets a delete that fails at the start, so a row the reader keeps is not taken later", async () => {
		await highlights.addHighlight(highlight);
		noteDeletes([{ kind: "highlight", id: "h1" }]);
		raw.exec(
			"CREATE TRIGGER busy BEFORE DELETE ON highlights BEGIN SELECT RAISE(ABORT, 'busy'); END",
		);
		await finishDeletes();
		raw.exec("DROP TRIGGER busy");
		await finishDeletes();
		expect(await highlights.getAllHighlights()).toHaveLength(1);
	});

	it("adds no second highlight when Undo follows a delete that failed", async () => {
		await highlights.addHighlight(highlight);
		const failing = vi.spyOn(queries, "deleteHighlight").mockRejectedValue(new Error("busy"));
		await run(() => shown.deleteHighlight({ id: "h1", bookId: BOOK, hasNote: true }));
		const removed = toasts.at(-1);
		await run(() => void commitRemovals());
		failing.mockRestore();
		await run(() => removed?.undo());
		expect(await highlights.getAllHighlights()).toEqual([highlight]);
		expect(toasts.at(-1)?.message).toBe("Couldn't delete it");
	});

	it("says so when Undo has nothing to bring back", async () => {
		await highlights.addHighlight(highlight);
		const reads = vi.spyOn(queries, "getHighlightsByBook").mockRejectedValue(new Error("busy"));
		await run(() => shown.deleteHighlight({ id: "h1", bookId: BOOK, hasNote: true }));
		reads.mockRestore();
		await run(() => void commitRemovals());
		await undo();
		expect(toasts.at(-1)?.message).toBe("Couldn't bring it back");
	});
});

describe("a book or entry taken out of a collection (LESE-432.8 ac-3, ac-4)", () => {
	const stored = async (id: string) =>
		(await collections.getCollections()).find((c) => c.id === id) as NonNullable<
			Awaited<ReturnType<typeof collections.getCollections>>[number]
		>;

	it("a book is named, and Undo puts it back at its old place", async () => {
		const shelf = await collections.createCollectionWithBooks(
			"Shelf",
			[BOOK, "bbbbbbbb", "cccccccc"],
			{ ordered: true },
			5,
		);
		const from = await stored(shelf.id);
		await run(() => shown.removeFrom(from, { title: "The Middle", bookId: "bbbbbbbb" }));
		expect(toasts.at(-1)?.message).toBe('Removed "The Middle" from Shelf');
		expect(await collections.getCollectionMembers(shelf.id)).toHaveLength(2);
		await undo();
		expect(
			(await collections.getCollectionMembers(shelf.id)).map((m) => [m.bookId, m.seriesIndex]),
		).toEqual([
			[BOOK, 1],
			["bbbbbbbb", 2],
			["cccccccc", 3],
		]);
	});

	it("a series' last book comes back with the series and its cover", async () => {
		const dune = await collections.createSeriesCollection("Dune", 1);
		await collections.addBooksToCollection(dune.id, [BOOK], 3, new Map([[BOOK, 4]]));
		await collections.setCollectionCover(dune.id, { kind: "book", bookId: BOOK }, 4);
		const from = await stored(dune.id);
		await run(() => shown.removeFrom(from, { title: "Dune", bookId: BOOK }));
		expect(await stored(dune.id)).toBeUndefined();
		await undo();
		expect(await stored(dune.id)).toMatchObject({ seriesKey: "dune", coverBookId: BOOK });
		expect((await collections.getCollectionMembers(dune.id))[0]?.seriesIndex).toBe(4);
	});

	it("an entry comes back at its place and beats the tombstone a server already holds", async () => {
		const shelf = await collections.createCollection("Hugo winners", 1);
		const entry = await entries.addCollectionEntry(
			shelf.id,
			{ title: "Hyperion", seriesIndex: 2 },
			5,
		);
		const from = await stored(shelf.id);
		await run(() => shown.removeFrom(from, { title: entry.title, entryId: entry.id }));
		const [tombstone] = await entries.getAllCollectionEntriesForSync();
		expect(tombstone?.deleted).toBe(true);
		await undo();
		const local = await entries.getAllCollectionEntriesForSync();
		expect(local).toEqual([{ ...entry, updatedAt: expect.any(Number) }]);
		const server = tombstone ? [collectionEntryToSync(tombstone)] : [];
		expect(buildCollectionEntryMerge(local, server).entries).toEqual([]);
		expect(local[0]?.updatedAt).toBeGreaterThan(tombstone?.updatedAt ?? 0);
	});
});
