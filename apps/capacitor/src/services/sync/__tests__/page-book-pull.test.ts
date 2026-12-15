import {
	SERVER_SYNC_CAPABILITIES,
	type SyncPulledHighlight,
	type SyncResponse,
	type SyncResponseBook,
	wordPos,
} from "@lesefluss/core";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeBook } from "../../../test/book-fixture";
import { createTestDb } from "../../db/__tests__/test-db";
import { type Book, books } from "../../db/schema";

const testDb = createTestDb();
vi.mock("../../db/index", () => ({
	get db() {
		return testDb.db;
	},
}));
vi.mock("@capacitor/preferences", () => {
	const store = new Map<string, string>();
	return {
		Preferences: {
			get: async ({ key }: { key: string }) => ({ value: store.get(key) ?? null }),
			set: async ({ key, value }: { key: string; value: string }) => {
				store.set(key, value);
			},
			remove: async ({ key }: { key: string }) => {
				store.delete(key);
			},
		},
	};
});
vi.mock("../../../test-hooks/sync", () => ({ exposeRemoteSettingsApply: () => {} }));
const carry = vi.hoisted(() => ({
	fails: false,
	losesRace: false,
	afterCarry: null as null | (() => Promise<void>),
}));
vi.mock("../../db/queries/page-books", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../db/queries/page-books")>();
	return {
		...actual,
		carryPageBookInto: async (...args: Parameters<typeof actual.carryPageBookInto>) => {
			if (carry.fails) throw new Error("disk full");
			if (carry.losesRace) return false;
			const carried = await actual.carryPageBookInto(...args);
			await carry.afterCarry?.();
			return carried;
		},
	};
});

const { applySnapshot } = await import("../apply-snapshot");
const { queries } = await import("../../db/queries");
const { getBook, getBookContent, getSourcePathsSeen, updateBook } = await import(
	"../../db/queries/books"
);
const { addBookmark, getBookmarksByBook } = await import("../../db/queries/bookmarks");
const { addHighlight, getHighlightsByBook } = await import("../../db/queries/highlights");

afterAll(() => testDb.close());

describe("a page book pulled to a device that lacks it", () => {
	it("is added with its cover, page progress and finished state", async () => {
		const snapshot = {
			books: [
				{
					bookId: "c0ffee00",
					title: "Saga",
					author: null,
					fileSize: 0,
					wordCount: 200_000,
					wordPosition: 199_400,
					finishedAt: 5_000,
					content: "",
					coverImage: "data:image/png;base64,iVBORw0KGgo=",
					chapterStatus: "fetched",
					deleted: false,
					positionUnit: "page",
					originalFormat: "cbz",
					sourceSha256: "a".repeat(64),
					updatedAt: 5_000,
					metadataUpdatedAt: 5_000,
				},
			],
			settings: null,
			highlights: [],
			glossaryEntries: [],
			series: [],
			readingSessions: [],
			serverCapabilities: [...SERVER_SYNC_CAPABILITIES],
			contentBookIds: [],
		} as unknown as SyncResponse;

		await applySnapshot(snapshot, [], { source: "sync", isFirstPull: true });

		const [book] = await queries.getBooksForSync();
		expect(book).toMatchObject({
			id: "c0ffee00",
			positionUnit: "page",
			wordCount: 200_000,
			wordPosition: 199_400,
			finishedAt: 5_000,
		});
		expect((await getBookContent("c0ffee00"))?.coverImage).toBeTruthy();
	});
});

describe("a page book another device merged away", () => {
	const SHA = "a".repeat(64);

	const local = (id: string, overrides: Partial<Book> = {}): Book =>
		makeBook({
			id,
			fileFormat: "pdf",
			positionUnit: "page",
			sourceSha256: SHA,
			wordCount: 200_000,
			wordPosition: wordPos(12_000),
			addedAt: id === "keep0001" ? 1 : 2,
			updatedAt: 1_000,
			...overrides,
		});

	const entry = (book: Book, overrides: Partial<SyncResponseBook> = {}): SyncResponseBook =>
		({
			bookId: book.id,
			title: book.title,
			author: null,
			fileSize: 0,
			wordCount: book.wordCount,
			wordPosition: book.wordPosition,
			content: "",
			chapterStatus: "fetched",
			deleted: false,
			positionUnit: book.positionUnit,
			sourceSha256: book.sourceSha256,
			addedAt: book.addedAt,
			updatedAt: book.updatedAt,
			metadataUpdatedAt: book.updatedAt,
			...overrides,
		}) as SyncResponseBook;

	const pull = async (entries: SyncResponseBook[], highlights: SyncPulledHighlight[] = []) =>
		applySnapshot(
			{
				books: entries,
				settings: null,
				highlights,
				glossaryEntries: [],
				series: [],
				readingSessions: [],
				serverCapabilities: [...SERVER_SYNC_CAPABILITIES],
				contentBookIds: [],
			} as unknown as SyncResponse,
			await testDb.db.select().from(books),
			{ source: "sync", isFirstPull: false },
		);

	beforeEach(() => {
		testDb.raw.exec("DELETE FROM books");
		testDb.raw.exec("DELETE FROM bookmarks");
		testDb.raw.exec("DELETE FROM highlights");
	});

	it("moves the highlights made here to the kept book, pushed or not (LESE-413.1)", async () => {
		const keep = local("keep0001");
		const drop = local("drop0001");
		await testDb.db.insert(books).values([keep, drop]);
		const mark = {
			startWord: wordPos(500),
			startCharInWord: 0,
			endWord: wordPos(505),
			endCharInWord: 0,
			color: "yellow" as const,
			note: null,
			text: "words",
			createdAt: 1_000,
			updatedAt: 2_000,
		};
		await addHighlight({ id: "h-drop", bookId: "drop0001", ...mark });
		await addHighlight({
			id: "h-unpushed",
			bookId: "drop0001",
			...mark,
			startWord: wordPos(900),
			endWord: wordPos(905),
		});

		await pull(
			[entry(keep), entry(drop, { deleted: true, mergedInto: "keep0001" })],
			[{ highlightId: "h-drop", bookId: "keep0001", deleted: false, ...mark }],
		);

		expect(await getBook("drop0001")).toBeUndefined();
		expect((await getHighlightsByBook("keep0001")).map((h) => h.id).sort()).toEqual([
			"h-drop",
			"h-unpushed",
		]);
	});

	it("C9v: carries the place and bookmarks read here into the kept book before it goes", async () => {
		const keep = local("keep0001", { wordPosition: wordPos(12_000) });
		const drop = local("drop0001", { wordPosition: wordPos(64_500), updatedAt: 1_500 });
		await testDb.db.insert(books).values([keep, drop]);
		await addBookmark({ bookId: "drop0001", word: wordPos(60_000) });

		await pull([entry(keep), entry(drop, { deleted: true, mergedInto: "keep0001" })]);

		expect(await getBook("drop0001")).toBeUndefined();
		const kept = await getBook("keep0001");
		expect(kept?.wordPosition).toBe(64_500);
		expect(kept?.updatedAt).toBe(1_500);
		expect((await getBookmarksByBook("keep0001")).map((b) => b.word)).toEqual([60_000]);
	});

	it("C9v: carries into a kept book that arrives in the same pull", async () => {
		const keep = local("keep0001", { wordPosition: wordPos(3_000) });
		const drop = local("drop0001", { wordPosition: wordPos(64_500) });
		await testDb.db.insert(books).values([drop]);

		await pull([entry(drop, { deleted: true, mergedInto: "keep0001" }), entry(keep)]);

		expect(await getBook("drop0001")).toBeUndefined();
		expect((await getBook("keep0001"))?.wordPosition).toBe(64_500);
	});

	it("C9v: the carried place outranks neither later reading of the kept book nor the kept book's own revision", async () => {
		const keep = local("keep0001", { wordPosition: wordPos(12_000), updatedAt: 3_000 });
		const drop = local("drop0001", { wordPosition: wordPos(64_500), updatedAt: 1_500 });
		await testDb.db.insert(books).values([keep, drop]);

		await pull([entry(keep), entry(drop, { deleted: true, mergedInto: "keep0001" })]);

		expect(await getBook("keep0001")).toMatchObject({ wordPosition: 64_500, updatedAt: 3_001 });
	});

	it("C9v: carries even when this device holds the copy as the older of the two", async () => {
		const keep = local("keep0001", { wordPosition: wordPos(12_000), addedAt: 5 });
		const drop = local("drop0001", { wordPosition: wordPos(64_500), addedAt: 2 });
		await testDb.db.insert(books).values([keep, drop]);

		await pull([entry(keep), entry(drop, { deleted: true, mergedInto: "keep0001" })]);

		expect(await getBook("drop0001")).toBeUndefined();
		expect((await getBook("keep0001"))?.wordPosition).toBe(64_500);
	});

	it("C9v: never moves the kept book back", async () => {
		const keep = local("keep0001", { wordPosition: wordPos(90_000), updatedAt: 2_000 });
		const drop = local("drop0001", { wordPosition: wordPos(64_500) });
		await testDb.db.insert(books).values([keep, drop]);

		await pull([entry(keep), entry(drop, { deleted: true, mergedInto: "keep0001" })]);

		expect(await getBook("drop0001")).toBeUndefined();
		expect(await getBook("keep0001")).toMatchObject({ wordPosition: 90_000, updatedAt: 2_000 });
	});

	it("C9w: carries nothing for a plain delete, another file or page count, or a word book", async () => {
		const keep = local("keep0001", { wordPosition: wordPos(3_000) });
		const plain = local("drop0001", { wordPosition: wordPos(64_500) });
		const otherFile = local("drop0002", {
			sourceSha256: "b".repeat(64),
			wordPosition: wordPos(70_500),
		});
		const otherCount = local("drop0003", { wordCount: 300_000, wordPosition: wordPos(80_500) });
		const words = local("drop0004", { positionUnit: "word", wordPosition: wordPos(150_000) });
		await testDb.db.insert(books).values([keep, plain, otherFile, otherCount, words]);

		await pull([
			entry(keep),
			entry(plain, { deleted: true }),
			entry(otherFile, { deleted: true, mergedInto: "keep0001" }),
			entry(otherCount, { deleted: true, mergedInto: "keep0001" }),
			entry(words, { deleted: true, mergedInto: "keep0001" }),
		]);

		for (const id of ["drop0001", "drop0002", "drop0003", "drop0004"])
			expect(await getBook(id)).toBeUndefined();
		expect(await getBook("keep0001")).toMatchObject({ wordPosition: 3_000, updatedAt: 1_000 });
		expect(await getBookmarksByBook("keep0001")).toEqual([]);
	});

	it("C9w: a kept book deleted here stays deleted and gains nothing", async () => {
		const keep = local("keep0001", { deleted: true, wordPosition: wordPos(3_000) });
		const drop = local("drop0001", { wordPosition: wordPos(64_500) });
		await testDb.db.insert(books).values([keep, drop]);
		await addBookmark({ bookId: "drop0001", word: wordPos(60_000) });

		await pull([entry(keep), entry(drop, { deleted: true, mergedInto: "keep0001" })]);

		expect(await getBook("drop0001")).toBeUndefined();
		expect(await getBook("keep0001")).toMatchObject({ deleted: true, wordPosition: 3_000 });
		expect(await getBookmarksByBook("keep0001")).toEqual([]);
	});

	it("C9w: a kept book deleted on the server is removed here and gains nothing", async () => {
		const keep = local("keep0001", { wordPosition: wordPos(3_000) });
		const drop = local("drop0001", { wordPosition: wordPos(64_500) });
		await testDb.db.insert(books).values([keep, drop]);

		await pull([
			entry(drop, { deleted: true, mergedInto: "keep0001" }),
			entry(keep, { deleted: true }),
		]);

		expect(await getBook("drop0001")).toBeUndefined();
		expect(await getBook("keep0001")).toBeUndefined();
	});

	it("C9w: a carry that fails keeps the copy for the next pull", async () => {
		const keep = local("keep0001", { wordPosition: wordPos(3_000) });
		const drop = local("drop0001", { wordPosition: wordPos(64_500) });
		await testDb.db.insert(books).values([keep, drop]);
		const merged = [entry(keep), entry(drop, { deleted: true, mergedInto: "keep0001" })];

		carry.fails = true;
		await pull(merged).finally(() => {
			carry.fails = false;
		});
		expect((await getBook("drop0001"))?.wordPosition).toBe(64_500);

		await pull(merged);
		expect(await getBook("drop0001")).toBeUndefined();
		expect((await getBook("keep0001"))?.wordPosition).toBe(64_500);
	});

	it("C9w: a carry that loses a race on the kept book keeps the copy for the next pull", async () => {
		const keep = local("keep0001", { wordPosition: wordPos(3_000) });
		const drop = local("drop0001", { wordPosition: wordPos(64_500) });
		await testDb.db.insert(books).values([keep, drop]);
		const merged = [entry(keep), entry(drop, { deleted: true, mergedInto: "keep0001" })];

		carry.losesRace = true;
		await pull(merged).finally(() => {
			carry.losesRace = false;
		});
		expect((await getBook("drop0001"))?.wordPosition).toBe(64_500);

		await pull(merged);
		expect(await getBook("drop0001")).toBeUndefined();
		expect((await getBook("keep0001"))?.wordPosition).toBe(64_500);
	});

	it("C9w: reading that reaches the copy during the carry keeps it for the next pull", async () => {
		const keep = local("keep0001", { wordPosition: wordPos(3_000) });
		const drop = local("drop0001", { wordPosition: wordPos(64_500) });
		await testDb.db.insert(books).values([keep, drop]);
		const merged = [entry(keep), entry(drop, { deleted: true, mergedInto: "keep0001" })];

		carry.afterCarry = () =>
			updateBook("drop0001", { wordPosition: wordPos(80_000), updatedAt: Date.now() + 5 });
		await pull(merged).finally(() => {
			carry.afterCarry = null;
		});
		expect((await getBook("drop0001"))?.wordPosition).toBe(80_000);

		await pull(merged);
		expect(await getBook("drop0001")).toBeUndefined();
		expect((await getBook("keep0001"))?.wordPosition).toBe(80_000);
	});

	it("C9w: a copy deleted here stays deleted and carries nothing", async () => {
		const keep = local("keep0001", { wordPosition: wordPos(3_000) });
		const drop = local("drop0001", { deleted: true, wordPosition: wordPos(64_500) });
		await testDb.db.insert(books).values([keep, drop]);

		await pull([entry(keep), entry(drop, { deleted: true, mergedInto: "keep0001" })]);

		expect(await getBook("drop0001")).toBeUndefined();
		expect((await getBook("keep0001"))?.wordPosition).toBe(3_000);
	});
});

describe("a book from a watched folder deleted on another device (LESE-270.6)", () => {
	it("is remembered as skipped even when this device never had it", async () => {
		const tombstone = {
			bookId: "c0ffee70",
			title: "Gone",
			author: null,
			fileSize: 0,
			wordCount: 0,
			wordPosition: 0,
			deleted: true,
			sourceConnectorId: "c0ffee01",
			sourcePath: "comics/part-7/gone.cbz",
			updatedAt: 9_000,
		};
		const snapshot = {
			books: [tombstone],
			settings: null,
			highlights: [],
			glossaryEntries: [],
			series: [],
			readingSessions: [],
			serverCapabilities: [...SERVER_SYNC_CAPABILITIES],
			contentBookIds: [],
		} as unknown as SyncResponse;

		await applySnapshot(snapshot, [], { source: "sync", isFirstPull: false });

		expect(await getBook("c0ffee70")).toBeFalsy();
		expect(await getSourcePathsSeen("c0ffee01")).toEqual(new Set(["comics/part-7/gone.cbz"]));
	});
});

describe("a copy's place in its owner's storage, on pull (LESE-368.7)", () => {
	const place = {
		isCopy: true,
		sourceConnectorId: "owen-c1",
		sourcePath: "comics/atlas.pdf",
		sourceOwnerId: "owen",
		sourceConnectorLabel: "Owen's comics",
	};
	const entry = (overrides: Partial<SyncResponseBook> = {}): SyncResponseBook =>
		({
			bookId: "c0py0001",
			title: "Atlas",
			author: null,
			fileSize: 0,
			wordCount: 200,
			wordPosition: 0,
			content: "",
			chapterStatus: "fetched",
			deleted: false,
			positionUnit: "page",
			originalFormat: "pdf",
			addedAt: 1,
			updatedAt: 1_000,
			metadataUpdatedAt: 1_000,
			...overrides,
		}) as SyncResponseBook;
	const pull = async (entries: SyncResponseBook[]) =>
		applySnapshot(
			{
				books: entries,
				settings: null,
				highlights: [],
				glossaryEntries: [],
				series: [],
				readingSessions: [],
				serverCapabilities: [...SERVER_SYNC_CAPABILITIES],
				contentBookIds: [],
			} as unknown as SyncResponse,
			await testDb.db.select().from(books),
			{ source: "sync", isFirstPull: false },
		);

	const clear = () => {
		testDb.raw.exec("DELETE FROM book_content");
		testDb.raw.exec("DELETE FROM books");
	};
	beforeEach(clear);

	it("stores it in the copy's own fields, never as the book's own place", async () => {
		await pull([entry(place)]);
		expect(await getBook("c0py0001")).toMatchObject({
			isCopy: true,
			sourceConnectorId: null,
			sourcePath: null,
			copyConnectorId: "owen-c1",
			copyPath: "comics/atlas.pdf",
			copyOwnerId: "owen",
			copyConnectorLabel: "Owen's comics",
			copyPlaceWithheld: false,
		});
	});

	it("follows the server: a moved place, then one withheld from a former member", async () => {
		await pull([entry(place)]);
		await pull([entry({ ...place, sourcePath: "comics/moved.pdf" })]);
		expect((await getBook("c0py0001"))?.copyPath).toBe("comics/moved.pdf");

		await pull([entry({ isCopy: true, sourcePlaceWithheld: true })]);
		expect(await getBook("c0py0001")).toMatchObject({
			sourceConnectorId: null,
			copyConnectorId: null,
			copyPath: null,
			copyOwnerId: null,
			copyConnectorLabel: null,
			copyPlaceWithheld: true,
		});
	});

	it("keeps no half place, and an own book's place stays its own", async () => {
		await pull([entry({ ...place, sourceOwnerId: undefined })]);
		expect(await getBook("c0py0001")).toMatchObject({ copyConnectorId: null, copyPath: null });

		clear();
		await pull([entry({ ...place, isCopy: false, sourceOwnerId: undefined })]);
		expect(await getBook("c0py0001")).toMatchObject({
			sourceConnectorId: "owen-c1",
			sourcePath: "comics/atlas.pdf",
			copyConnectorId: null,
		});
	});
});
