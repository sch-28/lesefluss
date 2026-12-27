// @vitest-environment node

import type { SQLInputValue } from "node:sqlite";
import { seriesCollectionId } from "@lesefluss/core";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "./test-db";

const { db, raw, close } = createTestDb();
vi.mock("../index", () => ({
	get db() {
		return db;
	},
}));
vi.mock("../../sync", () => ({ scheduleSyncPush: vi.fn() }));
vi.mock("../../query-client", () => ({ queryClient: { invalidateQueries: vi.fn() } }));
afterAll(close);

const collections = await import("../queries/collections");
const entries = await import("../queries/collection-entries");
const books = await import("../queries/books");
const { reconcileCollections, scheduleCollectionReconcile } = await import(
	"../../series-collections"
);
const { scheduleSyncPush } = await import("../../sync");

const SHA = "a".repeat(64);
const OTHER_SHA = "b".repeat(64);

function insertBook(id: string, overrides: Record<string, SQLInputValue> = {}) {
	const row: Record<string, SQLInputValue> = {
		id,
		title: id,
		file_format: "epub",
		size: 1,
		word_position: 0,
		word_count: 1000,
		is_active: 0,
		added_at: 0,
		deleted: 0,
		...overrides,
	};
	const keys = Object.keys(row);
	raw
		.prepare(`INSERT INTO books (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})`)
		.run(...Object.values(row));
}

function liveMembers(collectionId: string) {
	return raw
		.prepare(
			"SELECT book_id AS bookId, series_index AS seriesIndex, position FROM collection_books WHERE collection_id = ? AND deleted = 0 ORDER BY book_id",
		)
		.all(collectionId);
}

function entryRow(id: string) {
	return raw
		.prepare("SELECT deleted, linked_book_id AS linkedBookId FROM collection_entries WHERE id = ?")
		.get(id);
}

beforeEach(() => {
	raw.exec(
		"DELETE FROM collections; DELETE FROM collection_books; DELETE FROM collection_entries; DELETE FROM books;",
	);
	vi.mocked(scheduleSyncPush).mockClear();
});

describe("collection entries", () => {
	it("keeps a place for a missing book, in the members' order", async () => {
		const shelf = await collections.createCollection("Hugo winners", 1);
		await entries.addCollectionEntry(shelf.id, { title: "  Dune  ", seriesIndex: 2 }, 5);
		await entries.addCollectionEntry(shelf.id, { title: "Hyperion", seriesIndex: 1 }, 6);
		await entries.addCollectionEntry(shelf.id, { title: "Anathem" }, 7);
		const listed = await entries.getCollectionEntries(shelf.id);
		expect(listed.map((e) => e.title)).toEqual(["Hyperion", "Dune", "Anathem"]);
		expect(listed.every((e) => /^[0-9a-f]{16}$/.test(e.id))).toBe(true);
		await expect(entries.addCollectionEntry(shelf.id, { title: "   " })).rejects.toThrow();
	});

	it("removes an entry as a tombstone that syncs", async () => {
		const shelf = await collections.createCollection("Shelf", 1);
		const entry = await entries.addCollectionEntry(shelf.id, { title: "Dune" }, 5);
		await entries.removeCollectionEntry(entry.id, 9);
		expect(await entries.getCollectionEntries(shelf.id)).toEqual([]);
		const [synced] = await entries.getAllCollectionEntriesForSync();
		expect(synced).toMatchObject({ id: entry.id, deleted: true, updatedAt: 9 });
	});

	it("goes with its collection", async () => {
		const shelf = await collections.createCollection("Shelf", 1);
		const entry = await entries.addCollectionEntry(shelf.id, { title: "Dune" }, 5);
		await collections.deleteCollection(shelf.id, 9);
		expect(entryRow(entry.id)).toMatchObject({ deleted: 1 });
	});

	it("upserts newest wins", async () => {
		const shelf = await collections.createCollection("Shelf", 1);
		const entry = await entries.addCollectionEntry(shelf.id, { title: "Dune" }, 5);
		await entries.upsertCollectionEntries([{ ...entry, title: "Older", updatedAt: 4 }]);
		expect((await entries.getCollectionEntries(shelf.id))[0]?.title).toBe("Dune");
		await entries.upsertCollectionEntries([{ ...entry, title: "Newer", updatedAt: 6 }]);
		expect((await entries.getCollectionEntries(shelf.id))[0]?.title).toBe("Newer");
	});
});

describe("link-up when the book arrives", () => {
	it("puts the book with the same file at the entry's place, once", async () => {
		const shelf = await collections.createCollection("Hugo winners", 1);
		await collections.setCollectionOrdered(shelf.id, true, 2);
		const entry = await entries.addCollectionEntry(
			shelf.id,
			{ title: "Dune", sourceSha256: SHA, seriesIndex: 3, position: 0.5 },
			5,
		);
		insertBook("aaaaaaaa", { source_sha256: SHA, added_at: 10 });
		insertBook("bbbbbbbb", { source_sha256: OTHER_SHA, added_at: 1 });

		expect(await reconcileCollections()).toBe(1);
		expect(liveMembers(shelf.id)).toEqual([{ bookId: "aaaaaaaa", seriesIndex: 3, position: 0.5 }]);
		expect(entryRow(entry.id)).toEqual({ deleted: 1, linkedBookId: "aaaaaaaa" });
		expect(scheduleSyncPush).toHaveBeenCalledTimes(1);

		expect(await reconcileCollections()).toBe(0);
		expect(liveMembers(shelf.id)).toHaveLength(1);
	});

	it("tells which books hold a list entry's place while they stay in that list (LESE-377)", async () => {
		const shelf = await collections.createCollection("Shared", 1);
		await entries.addCollectionEntry(shelf.id, { title: "Dune", sourceSha256: SHA }, 5);
		insertBook("aaaaaaaa", { source_sha256: SHA });
		insertBook("bbbbbbbb", { source_sha256: OTHER_SHA });
		await reconcileCollections();
		expect(await entries.getListPlaceBookIds()).toEqual(new Set(["aaaaaaaa"]));

		raw.exec("UPDATE collection_books SET deleted = 1");
		expect(await entries.getListPlaceBookIds()).toEqual(new Set());
		raw.exec("UPDATE collection_books SET deleted = 0; UPDATE collections SET deleted = 1");
		expect(await entries.getListPlaceBookIds()).toEqual(new Set());
	});

	it("matches by series and number when there is no fingerprint", async () => {
		const shelf = await collections.createCollection("Favourites", 1);
		const entry = await entries.addCollectionEntry(
			shelf.id,
			{ title: "Children of Dune", bookSeriesName: "Dune", bookSeriesNumber: 3, seriesIndex: 1 },
			5,
		);
		insertBook("aaaaaaaa", { series_name: "Dune", series_index: 1 });
		insertBook("cccccccc", { series_name: "DUNE ", series_index: 3, added_at: 7 });

		await reconcileCollections();
		expect(liveMembers(shelf.id)).toEqual([{ bookId: "cccccccc", seriesIndex: 1, position: null }]);
		expect(entryRow(entry.id)).toMatchObject({ linkedBookId: "cccccccc" });
	});

	it("in a series collection, the entry's #N is the series number", async () => {
		const series = await collections.createSeriesCollection("Dune", 1);
		const entry = await entries.addCollectionEntry(
			series.id,
			{ title: "Dune Messiah", seriesIndex: 2 },
			5,
		);
		insertBook("bbbbbbbb", { series_name: "Dune", series_index: 2 });

		await reconcileCollections();
		expect(liveMembers(seriesCollectionId("dune"))).toEqual([
			{ bookId: "bbbbbbbb", seriesIndex: 2, position: null },
		]);
		expect(entryRow(entry.id)).toEqual({ deleted: 1, linkedBookId: "bbbbbbbb" });
	});

	it("in a series collection, an unnumbered entry takes the book's own number", async () => {
		const series = await collections.createSeriesCollection("Dune", 1);
		await entries.addCollectionEntry(series.id, { title: "Dune Messiah", sourceSha256: SHA }, 5);
		insertBook("bbbbbbbb", { source_sha256: SHA, series_name: "Dune", series_index: 2 });

		await reconcileCollections();
		expect(liveMembers(series.id)).toEqual([
			{ bookId: "bbbbbbbb", seriesIndex: 2, position: null },
		]);
	});

	it("does not put back a book the reader took out after the entry was made", async () => {
		const shelf = await collections.createCollection("Shelf", 1);
		const entry = await entries.addCollectionEntry(
			shelf.id,
			{ title: "Dune", sourceSha256: SHA },
			5,
		);
		insertBook("aaaaaaaa", { source_sha256: SHA });
		await collections.dismissBookFromCollection(shelf.id, "aaaaaaaa", 9);

		await reconcileCollections();
		expect(liveMembers(shelf.id)).toEqual([]);
		expect(entryRow(entry.id)).toMatchObject({ deleted: 1 });
	});

	it("keeps a dismissal when the entry is moved afterwards", async () => {
		const shelf = await collections.createCollection("Shelf", 1);
		const entry = await entries.addCollectionEntry(
			shelf.id,
			{ title: "Dune", sourceSha256: SHA },
			5,
		);
		insertBook("aaaaaaaa", { source_sha256: SHA });
		await collections.dismissBookFromCollection(shelf.id, "aaaaaaaa", 9);
		await entries.upsertCollectionEntries([{ ...entry, seriesIndex: 4, updatedAt: 12 }]);

		await reconcileCollections();
		expect(liveMembers(shelf.id)).toEqual([]);
	});

	it("only drops the entry when the book is a member already", async () => {
		const shelf = await collections.createCollection("Shelf", 1);
		insertBook("aaaaaaaa", { source_sha256: SHA });
		await collections.addBooksToCollection(shelf.id, ["aaaaaaaa"], 3);
		await entries.addCollectionEntry(
			shelf.id,
			{ title: "Dune", sourceSha256: SHA, seriesIndex: 9 },
			5,
		);

		await reconcileCollections();
		expect(liveMembers(shelf.id)).toEqual([
			{ bookId: "aaaaaaaa", seriesIndex: null, position: null },
		]);
		expect(await entries.getCollectionEntries(shelf.id)).toEqual([]);
	});

	it("leaves an entry whose book is not here, or only as a chapter or deleted", async () => {
		const shelf = await collections.createCollection("Shelf", 1);
		const entry = await entries.addCollectionEntry(
			shelf.id,
			{ title: "Dune", sourceSha256: SHA },
			5,
		);
		insertBook("aaaaaaaa", { source_sha256: SHA, deleted: 1 });
		insertBook("bbbbbbbb", { source_sha256: SHA, series_id: "dddddddd" });

		expect(await reconcileCollections()).toBe(0);
		expect(entryRow(entry.id)).toEqual({ deleted: 0, linkedBookId: null });
		expect(scheduleSyncPush).not.toHaveBeenCalled();
	});

	it("leaves entries of a deleted collection alone", async () => {
		const shelf = await collections.createCollection("Shelf", 1);
		const entry = await entries.addCollectionEntry(
			shelf.id,
			{ title: "Dune", sourceSha256: SHA },
			5,
		);
		raw.prepare("UPDATE collections SET deleted = 1 WHERE id = ?").run(shelf.id);
		insertBook("aaaaaaaa", { source_sha256: SHA });

		await reconcileCollections();
		expect(liveMembers(shelf.id)).toEqual([]);
		expect(entryRow(entry.id)).toMatchObject({ deleted: 0 });
	});

	it("two scheduled reconciles write one member", async () => {
		const shelf = await collections.createCollection("Shelf", 1);
		await entries.addCollectionEntry(shelf.id, { title: "Dune", sourceSha256: SHA }, 5);
		insertBook("aaaaaaaa", { source_sha256: SHA });

		await Promise.all([scheduleCollectionReconcile(), scheduleCollectionReconcile()]);
		expect(liveMembers(shelf.id)).toHaveLength(1);
		const rows = raw.prepare("SELECT count(*) AS n FROM collection_books").get() as { n: number };
		expect(rows.n).toBe(1);
	});
});

describe("entries keep their collection", () => {
	it("a series whose last book goes stays while an entry holds a place in it", async () => {
		const series = await collections.createSeriesCollection("Dune", 1);
		insertBook("aaaaaaaa", { series_name: "Dune", series_index: 1 });
		await collections.addBooksToCollection(series.id, ["aaaaaaaa"], 2);
		await entries.addCollectionEntry(series.id, { title: "Dune Messiah", seriesIndex: 2 }, 5);

		await collections.removeBooksFromCollection(series.id, ["aaaaaaaa"], 9);
		const row = raw.prepare("SELECT deleted FROM collections WHERE id = ?").get(series.id);
		expect(row).toEqual({ deleted: 0 });
	});

	it("an entry under a collection deleted elsewhere does not count as live", async () => {
		const shelf = await collections.createCollection("Shelf", 1);
		await entries.addCollectionEntry(shelf.id, { title: "Dune" }, 5);
		expect(await entries.hasLiveCollectionEntries()).toBe(true);
		raw.prepare("UPDATE collections SET deleted = 1 WHERE id = ?").run(shelf.id);
		expect(await entries.hasLiveCollectionEntries()).toBe(false);
	});
});

describe("deleting a book that holds an entry's place (LESE-432.9)", () => {
	async function listWithDune(series = false) {
		const shelf = series
			? await collections.createSeriesCollection("Saga", 1)
			: await collections.createCollection("Hugo winners", 1);
		await collections.setCollectionOrdered(shelf.id, true, 2);
		const entry = await entries.addCollectionEntry(
			shelf.id,
			{ title: "Dune", seriesIndex: 3, position: 0.5, sourceSha256: SHA },
			5,
		);
		insertBook("aaaaaaaa", { source_sha256: SHA, added_at: 10 });
		await reconcileCollections();
		return { shelf, entry };
	}

	it("puts the entry back at its place, and the same file links to it again", async () => {
		const { shelf, entry } = await listWithDune();
		await books.deleteBook("aaaaaaaa");
		expect(await entries.getCollectionEntries(shelf.id)).toMatchObject([
			{ id: entry.id, title: "Dune", seriesIndex: 3, position: 0.5, sourceSha256: SHA },
		]);
		const [synced] = await entries.getAllCollectionEntriesForSync();
		expect(synced).toMatchObject({ deleted: false, linkedBookId: null });
		expect(synced.updatedAt).toBeGreaterThan(5);

		insertBook("cccccccc", { source_sha256: SHA, added_at: 20 });
		expect(await reconcileCollections()).toBe(1);
		expect(liveMembers(shelf.id)).toContainEqual({
			bookId: "cccccccc",
			seriesIndex: 3,
			position: 0.5,
		});
		expect(await entries.getCollectionEntries(shelf.id)).toEqual([]);
	});

	it("goes with the copy a book was merged into instead of coming back", async () => {
		const { shelf, entry } = await listWithDune();
		insertBook("bbbbbbbb", { added_at: 20 });
		await collections.addBooksToCollection(shelf.id, ["bbbbbbbb"], 20);
		await books.deleteBook("aaaaaaaa", "bbbbbbbb");
		expect(await entries.getCollectionEntries(shelf.id)).toEqual([]);
		expect(entryRow(entry.id)).toEqual({ deleted: 1, linkedBookId: "bbbbbbbb" });

		await books.deleteBook("bbbbbbbb");
		expect(await entries.getCollectionEntries(shelf.id)).toMatchObject([
			{ id: entry.id, title: "Dune" },
		]);
	});

	it("follows the place the reader moved the book to, and forgets a book taken out", async () => {
		const { shelf } = await listWithDune();
		raw.exec("UPDATE collection_books SET series_index = 7, position = 2");
		await books.deleteBook("aaaaaaaa");
		expect(await entries.getCollectionEntries(shelf.id)).toMatchObject([
			{ seriesIndex: 7, position: 2 },
		]);

		raw.exec("DELETE FROM collection_entries; DELETE FROM collection_books; DELETE FROM books");
		const { shelf: second } = await listWithDune();
		await collections.removeBooksFromCollection(second.id, ["aaaaaaaa"], 30);
		await books.deleteBook("aaaaaaaa");
		expect(await entries.getCollectionEntries(second.id)).toEqual([]);
	});

	it("keeps a series alive when its only book goes", async () => {
		const { shelf } = await listWithDune(true);
		await books.deleteBook("aaaaaaaa");
		expect(await entries.getCollectionEntries(shelf.id)).toHaveLength(1);
		expect(raw.prepare("SELECT deleted FROM collections WHERE id = ?").get(shelf.id)).toMatchObject(
			{ deleted: 0 },
		);
	});
});

describe("filling an empty place (LESE-432.9)", () => {
	it("takes the entry's place", async () => {
		const shelf = await collections.createCollection("List", 1);
		const entry = await entries.addCollectionEntry(
			shelf.id,
			{ title: "Dune", seriesIndex: 2, position: 0.5 },
			5,
		);
		insertBook("aaaaaaaa");
		await collections.fillCollectionSlot(
			{ collectionId: shelf.id, kind: "entry", entryId: entry.id, index: 2 },
			"aaaaaaaa",
		);
		expect(liveMembers(shelf.id)).toEqual([{ bookId: "aaaaaaaa", seriesIndex: 2, position: 0.5 }]);
		expect(entryRow(entry.id)).toEqual({ deleted: 1, linkedBookId: "aaaaaaaa" });
	});

	it("takes the empty number, or the end when another book has it by now", async () => {
		const shelf = await collections.createCollection("List", 1);
		await collections.setCollectionOrdered(shelf.id, true, 2);
		insertBook("aaaaaaaa");
		insertBook("bbbbbbbb");
		const slot = { collectionId: shelf.id, kind: "number", index: 4 } as const;
		await collections.fillCollectionSlot(slot, "aaaaaaaa");
		await collections.fillCollectionSlot(slot, "bbbbbbbb");
		const members = liveMembers(shelf.id);
		expect(members[0]).toMatchObject({ bookId: "aaaaaaaa", seriesIndex: 4 });
		expect(members[1]?.bookId).toBe("bbbbbbbb");
		expect(members[1]?.seriesIndex).not.toBe(4);
	});

	it("takes a number whose book was deleted", async () => {
		const shelf = await collections.createCollection("List", 1);
		await collections.setCollectionOrdered(shelf.id, true, 2);
		insertBook("aaaaaaaa");
		insertBook("bbbbbbbb");
		const slot = { collectionId: shelf.id, kind: "number", index: 4 } as const;
		await collections.fillCollectionSlot(slot, "aaaaaaaa");
		await books.deleteBook("aaaaaaaa");
		await collections.fillCollectionSlot(slot, "bbbbbbbb");
		expect(liveMembers(shelf.id)[1]).toMatchObject({ bookId: "bbbbbbbb", seriesIndex: 4 });
	});
});
