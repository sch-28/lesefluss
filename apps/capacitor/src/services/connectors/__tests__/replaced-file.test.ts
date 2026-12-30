// @vitest-environment node
import { wordPos } from "@lesefluss/core";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeBook } from "../../../test/book-fixture";
import { createTestDb } from "../../db/__tests__/test-db";
import { type Book, books, readingSessions } from "../../db/schema";

const { db, raw, close } = createTestDb();
vi.mock("../../db/index", () => ({
	get db() {
		return db;
	},
}));
afterAll(close);

vi.mock("../../sync", () => ({ scheduleSyncPush: vi.fn() }));
vi.mock("../storage-fingerprint-queue", () => ({ prioritiseFingerprints: vi.fn(async () => {}) }));

const { adoptReplacedFile } = await import("../replaced-file");
const { getBook, updateBook } = await import("../../db/queries/books");
const { bookKeys } = await import("../../db/hooks/query-keys");
const { queryClient } = await import("../../query-client");
const { registerPositionFlush } = await import("../../position-flush");
const { _resetOwnRevisionsForTests, isOwnRevision } = await import("../../position-revisions");
const { scheduleSyncPush } = await import("../../sync");

const PLACE = { connectorId: "c1", path: "comics/a.cbz" };
const comic = (overrides: Partial<Book> = {}) =>
	makeBook({
		id: "b",
		fileFormat: "cbz",
		positionUnit: "page",
		sourceSha256: "old",
		sourceSize: 900,
		wordCount: 12_000,
		wordPosition: wordPos(2_000),
		updatedAt: 5_000,
		...overrides,
	});
const shorter = { pageCount: 8, size: 700, format: "cbz" };

beforeEach(() => {
	raw.exec("DELETE FROM books");
	raw.exec("DELETE FROM reading_sessions");
	queryClient.clear();
	_resetOwnRevisionsForTests();
	vi.mocked(scheduleSyncPush).mockClear();
});

describe("taking on a file replaced in the storage (LESE-437)", () => {
	it("keeps a page turned but not saved yet", async () => {
		await db.insert(books).values(comic());
		const unregister = registerPositionFlush(() =>
			updateBook("b", { wordPosition: wordPos(6_000), updatedAt: 6_000 }),
		);
		expect(await adoptReplacedFile("b", PLACE, shorter)).toBe("pages");
		unregister();
		expect(await getBook("b")).toMatchObject({ wordPosition: 6_000, updatedAt: 6_001 });
	});

	it("keeps the reading sessions, also one past the new last page", async () => {
		await db.insert(books).values(comic());
		const session = {
			id: "s",
			bookId: "b",
			mode: "scroll" as const,
			startedAt: 1_000,
			endedAt: 2_000,
			durationMs: 1_000,
			wordsRead: 0,
			startWord: wordPos(2_000),
			endWord: wordPos(11_000),
			furthestWord: wordPos(11_000),
			updatedAt: 2_000,
		};
		await db.insert(readingSessions).values(session);
		expect(await adoptReplacedFile("b", PLACE, shorter)).toBe("pages");
		expect(await db.select().from(readingSessions)).toEqual([expect.objectContaining(session)]);
	});

	it("marks the new revision as this device's own and pushes it", async () => {
		await db.insert(books).values(comic());
		await adoptReplacedFile("b", PLACE, shorter);
		expect(isOwnRevision("b", 5_001)).toBe(true);
		expect(scheduleSyncPush).toHaveBeenCalled();
	});

	it("refreshes a reader that still shows the row from before a folder check took the file on", async () => {
		await db.insert(books).values(comic({ wordCount: 8_000, sourceSize: 700 }));
		const key = bookKeys.detail("b");
		queryClient.setQueryData(key, comic());
		expect(await adoptReplacedFile("b", PLACE, shorter)).toBe("same");
		expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
	});

	it("refuses a file of another format", async () => {
		await db.insert(books).values(comic());
		expect(await adoptReplacedFile("b", PLACE, { ...shorter, format: "pdf" })).toBeNull();
		expect(await getBook("b")).toMatchObject({
			wordCount: 12_000,
			updatedAt: 5_000,
			sourceSha256: "old",
			sourceSize: 900,
		});
	});
});
