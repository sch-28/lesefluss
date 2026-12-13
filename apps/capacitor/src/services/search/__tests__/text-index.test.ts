// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DbDriverKind } from "../../db/driver";
import { createFtsTestDb } from "./fts-test-db";

let h: Awaited<ReturnType<typeof createFtsTestDb>>;
vi.mock("../../db", () => ({
	get db() {
		return h.db;
	},
	writeTransaction: <T>(fn: (tx: typeof h.db) => Promise<T>) => h.writeTransaction(fn),
	activeDriver: () => null,
}));
const stored = new Map<string, string>();
vi.stubGlobal("localStorage", {
	getItem: (k: string) => stored.get(k) ?? null,
	setItem: (k: string, v: string) => stored.set(k, v),
	removeItem: (k: string) => stored.delete(k),
});

const { TextIndex } = await import("../text-index");
const { onTextIndexSignals } = await import("../text-index-signals");
const { writePassageBatch, PASSAGES_PER_TRANSACTION } = await import("../text-index-store");
const { splitPassages } = await import("../passages");
const { readLongText } = await import("../../db/long-text");
const { bookContent } = await import("../../db/schema");
const books = await import("../../db/queries/books");
const series = await import("../../db/queries/series");

function bookRow(id: string, content: string) {
	return {
		id,
		title: `Book ${id}`,
		fileFormat: "txt",
		size: content.length,
		isActive: false,
		addedAt: 1,
		updatedAt: 1,
		metadataUpdatedAt: 1,
	};
}

let enabled = true;
let unlisten: () => void = () => {};

function makeIndex(kind: DbDriverKind | null = "native") {
	const index = new TextIndex({
		storageKind: () => kind,
		readEnabled: async () => enabled,
		writeEnabled: async (value) => {
			enabled = value;
		},
		readText: (id) =>
			readLongText(books.longText, bookContent, bookContent.content, bookContent.bookId, id),
		pause: async () => {},
	});
	unlisten = onTextIndexSignals({
		touch: (ids) => index.touch(ids),
		pause: (paused) => index.setPaused(paused),
	});
	return index;
}

function hits(word: string): string[] {
	return h
		.query(
			"SELECT DISTINCT c.book_id AS book_id FROM book_text_fts f JOIN book_text_chunks c ON c.id = f.rowid WHERE book_text_fts MATCH ? ORDER BY c.book_id",
			[`"${word}"`],
		)
		.map((row) => String(row.book_id));
}

function count(table: string): number {
	return Number(h.query(`SELECT count(*) AS n FROM ${table}`)[0]?.n);
}

function ftsExists(): boolean {
	return count("sqlite_master WHERE name = 'book_text_fts'") > 0;
}

async function addSeries(id: string, chapters: Array<[string, string]>) {
	await series.addSeriesWithChapters(
		{
			id,
			title: `Series ${id}`,
			sourceUrl: `https://example.test/${id}`,
			tocUrl: `https://example.test/${id}/toc`,
			provider: "rss",
			createdAt: 1,
			updatedAt: 1,
		},
		chapters.map(([chapterId], i) => ({
			...bookRow(chapterId, ""),
			seriesId: id,
			chapterIndex: i,
		})),
	);
	for (const [chapterId, text] of chapters) {
		if (text) await series.setChapterContent(chapterId, text);
	}
}

beforeEach(async () => {
	h = await createFtsTestDb();
	enabled = true;
});
afterEach(() => {
	unlisten();
	h.close();
});

describe("book text index", () => {
	it("indexes an imported book and finds words without their diacritics", async () => {
		const index = makeIndex();
		await index.start();
		await books.addBookWithContent(bookRow("a1", ""), "Hällo Welt, ein Buch über Bäume.");
		await index.idle();

		expect(hits("hallo")).toEqual(["a1"]);
		expect(hits("baume")).toEqual(["a1"]);
		const status = await index.status();
		expect(status.counts.books).toEqual({ searchable: 1, total: 1 });
		expect(status.sizeBytes).toBeGreaterThan(0);
	});

	it("reads as building, with the saved switch, before it started", async () => {
		await books.addBookWithContent(bookRow("a1", ""), "Not yet indexed.");
		const index = makeIndex();
		expect(await index.status()).toMatchObject({ enabled: true, building: true });
		enabled = false;
		const off = makeIndex();
		expect(await off.status()).toMatchObject({ enabled: false, building: false, sizeBytes: 0 });
	});

	it("indexes books added while the app was closed on the next start", async () => {
		await books.addBookWithContent(bookRow("a1", ""), "Quiet library before the start.");
		await books.addBookWithContent(bookRow("a2", ""), "Another quiet volume.");
		const index = makeIndex();
		await index.start();
		await index.idle();

		expect(hits("quiet")).toEqual(["a1", "a2"]);
	});

	it("replaces a book's text when it changes, also without a nudge", async () => {
		const index = makeIndex();
		await index.start();
		await books.addBookWithContent(bookRow("a1", ""), "Original wording here.");
		await index.idle();

		// A pull or an import path without a nudge: only the next reconcile sees it.
		h.query("UPDATE book_content SET content = ? WHERE book_id = 'a1'", ["Revised sentence now."]);
		h.query("UPDATE books SET content_rev = content_rev + 1 WHERE id = 'a1'");
		await index.reconcile();
		await index.idle();

		expect(hits("original")).toEqual([]);
		expect(hits("revised")).toEqual(["a1"]);
		expect(count("book_text_chunks WHERE book_id = 'a1'")).toBe(1);
	});

	it("follows a fetched series chapter and counts chapters apart from books", async () => {
		const index = makeIndex();
		await index.start();
		await books.addBookWithContent(bookRow("a1", ""), "A standalone book.");
		await addSeries("s1", [
			["c1", "Chapter one speaks of dragons."],
			["c2", ""],
		]);
		await index.idle();

		expect(hits("dragons")).toEqual(["c1"]);
		const { counts } = await index.status();
		expect(counts.books).toEqual({ searchable: 1, total: 1 });
		expect(counts.chapters).toEqual({ searchable: 1, total: 2 });

		await series.setChapterContent("c2", "Chapter two has griffins.");
		await index.idle();
		expect(hits("griffins")).toEqual(["c2"]);
	});

	it("removes a deleted book, a hard-deleted book and a deleted series", async () => {
		const index = makeIndex();
		await index.start();
		await books.addBookWithContent(bookRow("a1", ""), "Shared word gone.");
		await books.addBookWithContent(bookRow("a2", ""), "Shared word gone.");
		await addSeries("s1", [["c1", "Shared word gone."]]);
		await index.idle();
		expect(hits("shared")).toEqual(["a1", "a2", "c1"]);

		await books.deleteBook("a1");
		await books.hardDeleteBook("a2");
		await series.deleteSeries("s1");
		await index.idle();

		expect(hits("shared")).toEqual([]);
		expect(count("book_text_chunks")).toBe(0);
		expect(count("search_index_state")).toBe(0);
	});

	it("drops a book whose content row is cleaned up as an orphan", async () => {
		const index = makeIndex();
		await index.start();
		await books.addBookWithContent(bookRow("a1", ""), "Orphaned text.");
		await index.idle();

		h.query("DELETE FROM books WHERE id = 'a1'");
		await books.deleteOrphanedContentRows();
		await index.idle();

		expect(hits("orphaned")).toEqual([]);
		expect(count("search_index_state")).toBe(0);
	});

	it("heals a delete that happened while the app was closed", async () => {
		const index = makeIndex();
		await index.start();
		await books.addBookWithContent(bookRow("a1", ""), "Vanishing text.");
		await index.idle();
		unlisten();

		await books.hardDeleteBook("a1");
		const next = makeIndex();
		await next.start();
		await next.idle();

		expect(hits("vanishing")).toEqual([]);
		expect(count("book_text_chunks")).toBe(0);
	});

	it("never indexes a page book", async () => {
		await books.addBookWithContent(bookRow("p1", ""), "Text layer of a scanned page.");
		h.query("UPDATE books SET position_unit = 'page' WHERE id = 'p1'");
		const index = makeIndex();
		await index.start();
		await index.idle();

		expect(hits("scanned")).toEqual([]);
		expect((await index.status()).counts.books.total).toBe(0);
	});

	it("redoes a book that a crash left half indexed", async () => {
		const text = "alpha ".repeat(Math.ceil(((PASSAGES_PER_TRANSACTION + 20) * 2000) / 6));
		await books.addBookWithContent(bookRow("big", ""), text);
		const passages = splitPassages(text);
		expect(passages.length).toBeGreaterThan(PASSAGES_PER_TRANSACTION);
		h.query(
			"CREATE VIRTUAL TABLE book_text_fts USING fts5(text, content='', contentless_delete=1, tokenize='unicode61 remove_diacritics 2')",
		);
		// The first batch of a run cut off before its last one: rows, but no state.
		await writePassageBatch("big", text, passages.slice(0, PASSAGES_PER_TRANSACTION), {
			first: true,
			lastSig: null,
		});

		const index = makeIndex();
		await index.start();
		await index.idle();

		expect(count("book_text_chunks")).toBe(passages.length);
		expect((await index.status()).counts.books).toEqual({ searchable: 1, total: 1 });
	});

	it("holds while paused and goes on when resumed", async () => {
		const index = makeIndex();
		await index.start();
		index.setPaused(true);
		await books.addBookWithContent(bookRow("a1", ""), "Paused words.");
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(count("search_index_state")).toBe(0);

		index.setPaused(false);
		await index.idle();
		expect(hits("paused")).toEqual(["a1"]);
	});

	it("turned off removes the index and shows 0; turned on rebuilds it", async () => {
		const index = makeIndex();
		await index.start();
		await books.addBookWithContent(bookRow("a1", ""), "Switch text.");
		await index.idle();

		await index.setEnabled(false);
		expect(enabled).toBe(false);
		expect(ftsExists()).toBe(false);
		expect(count("book_text_chunks")).toBe(0);
		let status = await index.status();
		expect(status).toMatchObject({ enabled: false, sizeBytes: 0, building: false });

		await books.addBookWithContent(bookRow("a2", ""), "Added while off.");
		await index.idle();
		expect(ftsExists()).toBe(false);

		await index.setEnabled(true);
		await index.idle();
		expect(hits("switch")).toEqual(["a1"]);
		expect(hits("added")).toEqual(["a2"]);
		status = await index.status();
		expect(status.sizeBytes).toBeGreaterThan(0);
		expect(status.counts.books).toEqual({ searchable: 2, total: 2 });
	});

	it("starts with the index removed when the switch was turned off", async () => {
		const index = makeIndex();
		await index.start();
		await books.addBookWithContent(bookRow("a1", ""), "Leftover.");
		await index.idle();
		unlisten();

		enabled = false;
		const next = makeIndex();
		await next.start();
		expect(ftsExists()).toBe(false);
		expect(count("search_index_state")).toBe(0);
	});

	it("is not available on the legacy store and changes nothing there", async () => {
		await books.addBookWithContent(bookRow("a1", ""), "Legacy store text.");
		const index = makeIndex("legacy");
		await index.start();
		await books.addBookWithContent(bookRow("a2", ""), "More legacy text.");
		await index.idle();

		expect(ftsExists()).toBe(false);
		expect(count("book_text_chunks")).toBe(0);
		const status = await index.status();
		expect(status).toMatchObject({ available: false, sizeBytes: 0, building: false });
		expect((await books.getBooks()).map((b) => b.id).sort()).toEqual(["a1", "a2"]);
	});
});

describe.skipIf(!process.env.LESEFLUSS_SEARCH_PERF)("book text index, measured", () => {
	it("builds for a large library", async () => {
		const BOOKS = Number(process.env.LESEFLUSS_SEARCH_PERF_BOOKS ?? 100);
		const words =
			"the quiet river ran past old stone houses where children played and merchants argued about prices";
		const sentence = (i: number) =>
			`${words
				.split(" ")
				.slice(i % 7)
				.join(" ")} word${i % 5000}. `;
		let text = "";
		for (let i = 0; text.length < 300_000; i++) text += sentence(i);
		for (let b = 0; b < BOOKS; b++) {
			await books.addBookWithContent(bookRow(`b${b}`, ""), `${text}book${b}`);
		}
		const index = makeIndex();
		const started = performance.now();
		await index.start();
		await index.idle();
		const ms = performance.now() - started;
		const { sizeBytes, counts } = await index.status();
		const contentBytes = BOOKS * text.length;
		process.stderr.write(
			`search index: ${BOOKS} books x ${text.length} chars, ${Math.round(ms)} ms, ${(sizeBytes / 1e6).toFixed(1)} MB index for ${(contentBytes / 1e6).toFixed(1)} MB text (${((sizeBytes / contentBytes) * 100).toFixed(0)}%)\n`,
		);
		expect(counts.books.searchable).toBe(BOOKS);
	}, 600_000);
});
