// @vitest-environment node

import type { SQLInputValue } from "node:sqlite";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "./test-db";

const { db, raw, close } = createTestDb();
vi.mock("../index", () => ({
	get db() {
		return db;
	},
	writeTransaction: async <T>(fn: (tx: typeof db) => Promise<T>) => {
		raw.exec("BEGIN");
		try {
			const result = await fn(db);
			raw.exec("COMMIT");
			return result;
		} catch (err) {
			raw.exec("ROLLBACK");
			throw err;
		}
	},
}));
vi.mock("../../sync", () => ({ scheduleSyncPush: vi.fn() }));
vi.mock("../../query-client", () => ({ queryClient: { invalidateQueries: vi.fn() } }));
afterAll(close);

const collections = await import("../queries/collections");
const entries = await import("../queries/collection-entries");
const { getBookFileHashes, writeSharedCollectionCopy } = await import(
	"../queries/shared-collection-copy"
);

function insertBook(id: string, overrides: Record<string, SQLInputValue> = {}) {
	const row: Record<string, SQLInputValue> = {
		id,
		title: id,
		file_format: "cbz",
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

async function shown(collectionId: string) {
	const members = await collections.getCollectionMembers(collectionId);
	const missing = await entries.getCollectionEntries(collectionId);
	return [
		...members.map((m) => ({ n: m.seriesIndex, at: m.position, what: `book:${m.bookId}` })),
		...missing.map((e) => ({ n: e.seriesIndex, at: e.position, what: `entry:${e.title}` })),
	]
		.sort((a, b) => (a.at ?? 0) - (b.at ?? 0))
		.map((s) => `${s.n} ${s.what}`);
}

beforeEach(() => {
	raw.exec(
		"DELETE FROM collections; DELETE FROM collection_books; DELETE FROM collection_entries; DELETE FROM books;",
	);
});

describe("a shared list's copy", () => {
	it("is an ordered collection with the reader's own books linked and the rest missing", async () => {
		insertBook("mine-1");
		insertBook("mine-3");
		await writeSharedCollectionCopy(
			"copy0001",
			"  Middle-earth ",
			[
				{ title: "One", number: 1, bookId: "mine-1" },
				{ title: "Two", number: 2, bookId: null },
				{ title: "Three", number: 3, bookId: "mine-3" },
			],
			10,
		);
		const [copy] = await collections.getCollections();
		expect(copy).toMatchObject({
			id: "copy0001",
			name: "Middle-earth",
			ordered: true,
			seriesKey: null,
			coverImage: null,
			coverBookId: null,
			bookCount: 2,
		});
		expect(await shown("copy0001")).toEqual(["1 book:mine-1", "2 entry:Two", "3 book:mine-3"]);
		const [entry] = await entries.getCollectionEntries("copy0001");
		// The friend's copy never holds the sender's file hash.
		expect(entry).toMatchObject({ sourceSha256: null, linkedBookId: null, author: null });
	});

	it("gives a book only one place; a second place for it stays missing", async () => {
		insertBook("mine-1");
		await writeSharedCollectionCopy(
			"copy0001",
			"List",
			[
				{ title: "One", number: 1, bookId: "mine-1" },
				{ title: "One again", number: 2, bookId: "mine-1" },
			],
			10,
		);
		expect(await shown("copy0001")).toEqual(["1 book:mine-1", "2 entry:One again"]);
	});

	it("an update replaces the places and keeps the reader's own name", async () => {
		insertBook("mine-1");
		insertBook("mine-2");
		await writeSharedCollectionCopy(
			"copy0001",
			"Sender's name",
			[
				{ title: "One", number: 1, bookId: "mine-1" },
				{ title: "Two", number: 2, bookId: null },
			],
			10,
		);
		await collections.renameCollection("copy0001", "My name", 11);
		await writeSharedCollectionCopy(
			"copy0001",
			"Sender's new name",
			[
				{ title: "Two", number: 1, bookId: "mine-2" },
				{ title: "One", number: 2, bookId: "mine-1" },
				{ title: "Three", number: 3, bookId: null },
			],
			20,
		);
		expect((await collections.getCollections())[0]?.name).toBe("My name");
		expect(await shown("copy0001")).toEqual(["1 book:mine-2", "2 book:mine-1", "3 entry:Three"]);
	});

	it("an update writes into the copy's entry rows instead of adding new ones", async () => {
		const entryRows = () =>
			raw
				.prepare(
					"SELECT title, deleted, updated_at AS updatedAt FROM collection_entries ORDER BY position",
				)
				.all();
		const places = (...titles: string[]) =>
			titles.map((title, i) => ({ title, number: i + 1, bookId: null }));
		await writeSharedCollectionCopy("copy0001", "List", places("One", "Two", "Three"), 10);
		const ids = raw.prepare("SELECT id FROM collection_entries ORDER BY position").all();

		await writeSharedCollectionCopy("copy0001", "List", places("Uno", "Dos", "Tres"), 20);
		await writeSharedCollectionCopy("copy0001", "List", places("Eins", "Zwei"), 30);
		expect(raw.prepare("SELECT id FROM collection_entries ORDER BY position").all()).toEqual(ids);
		expect(entryRows()).toEqual([
			{ title: "Eins", deleted: 0, updatedAt: 30 },
			{ title: "Zwei", deleted: 0, updatedAt: 30 },
			{ title: "Tres", deleted: 1, updatedAt: 30 },
		]);

		await writeSharedCollectionCopy("copy0001", "List", places("A", "B", "C"), 40);
		expect(entryRows().filter((row) => row.deleted === 0)).toHaveLength(3);
		expect(entryRows()).toHaveLength(4);
	});

	it("does not bring back a copy the reader deleted", async () => {
		await writeSharedCollectionCopy(
			"copy0001",
			"List",
			[{ title: "One", number: 1, bookId: null }],
			10,
		);
		await collections.deleteCollection("copy0001", 11);
		await expect(
			writeSharedCollectionCopy(
				"copy0001",
				"List",
				[{ title: "One", number: 1, bookId: null }],
				20,
			),
		).rejects.toThrow("SHARED_COPY_GONE");
		expect(await collections.getCollections()).toEqual([]);
	});

	it("matches against live books that have a file hash", async () => {
		insertBook("with", { source_sha256: "a".repeat(64) });
		insertBook("without");
		insertBook("gone", { source_sha256: "b".repeat(64), deleted: 1 });
		expect(await getBookFileHashes()).toEqual([{ id: "with", sourceSha256: "a".repeat(64) }]);
	});
});
