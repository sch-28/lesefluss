// @vitest-environment node
import { wordPos } from "@lesefluss/core";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeBook } from "../../../test/book-fixture";
import { type Book, books } from "../schema";
import { createTestDb } from "./test-db";

const { db, raw, close } = createTestDb();
vi.mock("../index", () => ({
	get db() {
		return db;
	},
}));
afterAll(close);

const { deleteBook, getBook, writeReaderPosition } = await import("../queries/books");
const { addBookmark, getBookmarksByBook } = await import("../queries/bookmarks");
const { addHighlight, getHighlightsByBook } = await import("../queries/highlights");
const {
	addPageMarks,
	getPageMarksByBook,
	getUnpushedPageMarks,
	markPageMarksPushed,
	putPageMarks,
} = await import("../queries/page-marks");
const {
	adoptReplacedPageFile,
	attachPageBookFile,
	carryPageBookInto,
	duplicatePageBooks,
	findPageBookBySource,
	findBookCopy,
	keepPageDirectionHint,
	listUnfingerprintedStorageBooks,
	setPageOptions,
} = await import("../queries/page-books");

const SHA = "a".repeat(64);
const file = { filePath: `originals/${SHA}.pdf`, sha256: SHA, format: "pdf" };

const pageBook = (overrides: Partial<Book>) =>
	makeBook({
		fileFormat: "pdf",
		positionUnit: "page",
		sourceSha256: SHA,
		wordCount: 120_000,
		...overrides,
	});

const insert = (...rows: Book[]) => db.insert(books).values(rows);

beforeEach(() => {
	raw.exec("DELETE FROM books");
	raw.exec("DELETE FROM bookmarks");
	raw.exec("DELETE FROM page_marks");
	raw.exec("DELETE FROM highlights");
});

const penMark = (id: string, bookId: string, updatedAt = 4_000) => ({
	id,
	bookId,
	page: 3,
	kind: "pen" as const,
	color: "pink" as const,
	width: "thin" as const,
	geom: "[[0.1,0.1],[0.2,0.2]]",
	text: null,
	deleted: false,
	createdAt: 1_000,
	updatedAt,
});

const highlightOn = (id: string, bookId: string, startWord: number) => ({
	id,
	bookId,
	startWord: wordPos(startWord),
	endWord: wordPos(startWord + 5),
	color: "yellow",
	note: null,
	text: "words",
	createdAt: 1_000,
	updatedAt: 2_000,
});

describe("finding the page book a picked file belongs to", () => {
	it("matches a live page book with that fingerprint and no file here", async () => {
		await insert(pageBook({ id: "synced" }));
		expect((await findPageBookBySource(SHA))?.id).toBe("synced");
	});

	it("never matches a deleted book, a book with its file, a word book or another file", async () => {
		await insert(
			pageBook({ id: "gone", deleted: true }),
			pageBook({ id: "has-file", filePath: "originals/x.pdf" }),
			pageBook({ id: "words", positionUnit: "word" }),
			pageBook({ id: "other", sourceSha256: "b".repeat(64) }),
		);
		expect(await findPageBookBySource(SHA)).toBeNull();
	});

	it("names the live book that already has the file as the copy, never a tombstone or a book without it (LESE-300)", async () => {
		await insert(
			pageBook({ id: "gone", deleted: true, filePath: "originals/x.pdf" }),
			pageBook({ id: "synced" }),
			pageBook({ id: "other", sourceSha256: "b".repeat(64), filePath: "originals/y.pdf" }),
		);
		expect(await findBookCopy(SHA)).toBeNull();
		await insert(pageBook({ id: "has-file", filePath: "originals/x.pdf" }));
		expect((await findBookCopy(SHA))?.id).toBe("has-file");
	});

	it("names a book of words with the file as the copy too, as a text PDF read as text (LESE-310)", async () => {
		await insert(pageBook({ id: "words", positionUnit: "word", filePath: "originals/z.pdf" }));
		expect((await findBookCopy(SHA))?.id).toBe("words");
	});
});

describe("the storage books still waiting for their file's fingerprint (LESE-418)", () => {
	it("lists own live page books from storage without a fingerprint, oldest added first", async () => {
		const stored = { sourceConnectorId: "c1", sourcePath: "/comics/a.cbz", sourceSha256: null };
		await insert(
			pageBook({ ...stored, id: "later", addedAt: 2_000 }),
			pageBook({ ...stored, id: "first", addedAt: 1_000 }),
			pageBook({ ...stored, id: "hashed", sourceSha256: SHA }),
			pageBook({ ...stored, id: "gone", deleted: true }),
			pageBook({ ...stored, id: "copy", isCopy: true }),
			pageBook({ ...stored, id: "words", positionUnit: "word" }),
			pageBook({ ...stored, id: "imported", sourceConnectorId: null, sourcePath: null }),
		);
		expect(await listUnfingerprintedStorageBooks()).toEqual([
			{ id: "first", connectorId: "c1" },
			{ id: "later", connectorId: "c1" },
		]);
	});
});

describe("attaching a file to a page book", () => {
	it("records the file and leaves the place and its revision alone", async () => {
		await insert(pageBook({ id: "b1", wordPosition: wordPos(64_250), updatedAt: 777 }));
		expect(await attachPageBookFile("b1", file, SHA)).toBe(true);
		const row = await getBook("b1");
		expect(row).toMatchObject({
			filePath: file.filePath,
			originalSha256: SHA,
			originalFormat: "pdf",
			wordPosition: 64_250,
			updatedAt: 777,
		});
	});

	it("never replaces an attached file", async () => {
		await insert(pageBook({ id: "b1", filePath: "originals/mine.pdf" }));
		expect(await attachPageBookFile("b1", file, SHA)).toBe(false);
		expect((await getBook("b1"))?.filePath).toBe("originals/mine.pdf");
	});

	it("refuses a deleted book and a different fingerprint", async () => {
		await insert(pageBook({ id: "gone", deleted: true }), pageBook({ id: "other" }));
		expect(await attachPageBookFile("gone", file, SHA)).toBe(false);
		expect(await attachPageBookFile("other", file, "c".repeat(64))).toBe(false);
		expect((await getBook("gone"))?.filePath).toBeNull();
		expect((await getBook("other"))?.filePath).toBeNull();
	});
});

describe("two library entries of one file", () => {
	it("keeps the earlier added book, the same choice on every device", () => {
		const a = pageBook({ id: "zz", addedAt: 100 });
		const b = pageBook({ id: "aa", addedAt: 200 });
		const tie = pageBook({ id: "ab", addedAt: 200 });
		expect(duplicatePageBooks([b, a]).map((p) => [p.keep.id, p.drop.id])).toEqual([["zz", "aa"]]);
		expect(duplicatePageBooks([tie, b]).map((p) => [p.keep.id, p.drop.id])).toEqual([["aa", "ab"]]);
	});

	it("pairs no books of another unit, another page count, no fingerprint or a tombstone", () => {
		const list = [
			pageBook({ id: "p1" }),
			pageBook({ id: "words", positionUnit: "word" }),
			pageBook({ id: "longer", wordCount: 121_000 }),
			pageBook({ id: "gone", deleted: true }),
			pageBook({ id: "n1", sourceSha256: null }),
			pageBook({ id: "n2", sourceSha256: null }),
		];
		expect(duplicatePageBooks(list)).toEqual([]);
	});
});

describe("merging two page books of one file", () => {
	it("moves the further place to the kept book with a revision above both", async () => {
		await insert(
			pageBook({ id: "keep", addedAt: 1, wordPosition: wordPos(10_000), updatedAt: 5_000 }),
			pageBook({
				id: "drop",
				addedAt: 2,
				wordPosition: wordPos(64_500),
				updatedAt: 9_000,
				lastRead: 8_000,
			}),
		);
		expect(await carryPageBookInto("keep", "drop")).toBe(true);
		const kept = await getBook("keep");
		expect(kept?.wordPosition).toBe(64_500);
		expect(kept?.updatedAt).toBeGreaterThan(9_000);
		expect(kept?.lastRead).toBe(8_000);
	});

	it("keeps the kept book's place when it is the further one", async () => {
		await insert(
			pageBook({ id: "keep", addedAt: 1, wordPosition: wordPos(90_000), updatedAt: 5_000 }),
			pageBook({ id: "drop", addedAt: 2, wordPosition: wordPos(64_500), updatedAt: 9_000 }),
		);
		expect(await carryPageBookInto("keep", "drop")).toBe(true);
		expect(await getBook("keep")).toMatchObject({ wordPosition: 90_000, updatedAt: 5_000 });
	});

	it("unions the bookmarks, the same rows when both devices merge", async () => {
		await insert(pageBook({ id: "keep", addedAt: 1 }), pageBook({ id: "drop", addedAt: 2 }));
		await addBookmark({ bookId: "keep", word: wordPos(3_000) }, 10);
		await addBookmark({ bookId: "drop", word: wordPos(3_000) }, 10);
		const own = await addBookmark({ bookId: "drop", word: wordPos(7_000), label: "Map" }, 10);
		expect(await carryPageBookInto("keep", "drop")).toBe(true);
		expect(await carryPageBookInto("keep", "drop")).toBe(true);
		const marks = await getBookmarksByBook("keep");
		expect(marks.map((m) => [m.word, m.label])).toEqual([
			[3_000, null],
			[7_000, "Map"],
		]);
		expect(marks[1].id).toBe(`m-${own.id}`);
		expect(await getBookmarksByBook("drop")).toHaveLength(2);
	});

	it("moves the dropped book's file to a kept book without one, and finishes it earliest", async () => {
		await insert(
			pageBook({ id: "keep", addedAt: 1, finishedAt: 9_000 }),
			pageBook({ id: "drop", addedAt: 2, filePath: file.filePath, finishedAt: 4_000 }),
		);
		expect(await carryPageBookInto("keep", "drop")).toBe(true);
		expect(await getBook("keep")).toMatchObject({ filePath: file.filePath, finishedAt: 4_000 });
	});

	it("refuses across units, page counts, a deleted book or the wrong direction", async () => {
		await insert(
			pageBook({ id: "keep", addedAt: 1 }),
			pageBook({ id: "words", addedAt: 2, positionUnit: "word", wordPosition: wordPos(99_000) }),
			pageBook({ id: "longer", addedAt: 2, wordCount: 200_000, wordPosition: wordPos(99_000) }),
			pageBook({ id: "gone", addedAt: 2, deleted: true, wordPosition: wordPos(99_000) }),
			pageBook({ id: "later", addedAt: 2, wordPosition: wordPos(99_000) }),
		);
		for (const drop of ["words", "longer", "gone"]) {
			expect(await carryPageBookInto("keep", drop)).toBe(false);
		}
		expect(await carryPageBookInto("later", "keep")).toBe(false);
		expect((await getBook("keep"))?.wordPosition).toBe(0);
		expect(raw.prepare("SELECT count(*) AS n FROM bookmarks").get()).toEqual({ n: 0 });
	});
});

describe("a page book's page options", () => {
	const RTL = { direction: "rtl", coverAlone: true } as const;
	const placeOf = async (id: string) => {
		const book = await getBook(id);
		return {
			wordPosition: book?.wordPosition,
			updatedAt: book?.updatedAt,
			lastRead: book?.lastRead,
		};
	};

	it("C10b: the reader's change stamps the options above any earlier stamp and writes no position", async () => {
		await insert(
			pageBook({ id: "o1", wordPosition: wordPos(64_250), updatedAt: 777, lastRead: 5 }),
		);
		const before = await placeOf("o1");
		await setPageOptions("o1", RTL, 1_000);
		expect((await getBook("o1"))?.pageOptions).toBe(JSON.stringify(RTL));
		expect((await getBook("o1"))?.pageOptionsUpdatedAt).toBe(1_000);
		await setPageOptions("o1", { ...RTL, direction: "ltr" }, 900);
		expect((await getBook("o1"))?.pageOptionsUpdatedAt).toBe(1_001);
		expect(await placeOf("o1")).toEqual(before);
	});

	it("C10c: the file's hint is kept once, unstamped, only where nothing is set", async () => {
		await insert(
			pageBook({ id: "unset", wordPosition: wordPos(3_000), updatedAt: 9 }),
			pageBook({
				id: "chosen",
				pageOptions: JSON.stringify({ direction: "ltr", coverAlone: false }),
				pageOptionsUpdatedAt: 50,
			}),
			pageBook({ id: "stamped", pageOptions: null, pageOptionsUpdatedAt: 40 }),
		);
		const before = await placeOf("unset");
		await keepPageDirectionHint("unset", "rtl");
		await keepPageDirectionHint("chosen", "rtl");
		await keepPageDirectionHint("stamped", "rtl");
		const unset = await getBook("unset");
		expect(unset?.pageOptions).toBe(JSON.stringify(RTL));
		expect(unset?.pageOptionsUpdatedAt).toBe(0);
		expect(await placeOf("unset")).toEqual(before);
		expect((await getBook("chosen"))?.pageOptions).toContain('"ltr"');
		expect((await getBook("stamped"))?.pageOptions).toBeNull();
	});

	it("stores Offset only while it is on, so a server that pre-dates it keeps taking the options", async () => {
		await insert(pageBook({ id: "spread" }));
		await setPageOptions("spread", { ...RTL, offset: false }, 1_000);
		expect((await getBook("spread"))?.pageOptions).toBe(JSON.stringify(RTL));
		await setPageOptions("spread", { ...RTL, offset: true }, 2_000);
		expect(JSON.parse((await getBook("spread"))?.pageOptions ?? "")).toEqual({
			...RTL,
			offset: true,
		});
	});

	it("C10c: the reader's own pick outranks the kept hint, so it is the one that syncs", async () => {
		await insert(pageBook({ id: "manga" }));
		await keepPageDirectionHint("manga", "rtl");
		await setPageOptions("manga", { direction: "ltr", coverAlone: false }, 2_000);
		await keepPageDirectionHint("manga", "rtl");
		const book = await getBook("manga");
		expect(book?.pageOptions).toContain('"ltr"');
		expect(book?.pageOptionsUpdatedAt).toBe(2_000);
	});
});

describe("merging keeps the drawings and highlights of both page books", () => {
	it("moves the dropped book's drawings and highlights to the kept book, so deleting it loses none (LESE-413.1)", async () => {
		await insert(pageBook({ id: "keep", addedAt: 1 }), pageBook({ id: "drop", addedAt: 2 }));
		await addPageMarks([penMark("aaaa0001", "keep")]);
		await addPageMarks([penMark("bbbb0001", "drop")]);
		await addHighlight(highlightOn("h-keep", "keep", 100));
		await addHighlight(highlightOn("h-drop", "drop", 500));
		await addHighlight(highlightOn("h-twin", "drop", 100));
		expect(await carryPageBookInto("keep", "drop")).toBe(true);
		await deleteBook("drop", "keep");

		expect((await getPageMarksByBook("keep")).map((m) => m.id).sort()).toEqual([
			"aaaa0001",
			"bbbb0001",
		]);
		expect((await getHighlightsByBook("keep")).map((h) => h.id)).toEqual(["h-keep", "h-drop"]);
	});

	it("pushes the moved drawings under the kept book, and another device's pull moves its copy too (LESE-413.1)", async () => {
		await insert(pageBook({ id: "keep", addedAt: 1 }), pageBook({ id: "drop", addedAt: 2 }));
		await addPageMarks([penMark("bbbb0001", "drop")]);
		await markPageMarksPushed([{ id: "bbbb0001", updatedAt: 4_000 }]);
		expect(await carryPageBookInto("keep", "drop")).toBe(true);

		const [pushed] = await getUnpushedPageMarks();
		expect(pushed).toMatchObject({ id: "bbbb0001", bookId: "keep" });
		expect(pushed.updatedAt).toBeGreaterThan(4_000);

		raw.exec("DELETE FROM page_marks");
		await addPageMarks([penMark("bbbb0001", "drop")]);
		await putPageMarks([pushed]);
		expect((await getPageMarksByBook("keep")).map((m) => m.id)).toEqual(["bbbb0001"]);
		expect(await getPageMarksByBook("drop")).toEqual([]);
	});

	it("moves the drawings only once when the merge runs again", async () => {
		await insert(pageBook({ id: "keep", addedAt: 1 }), pageBook({ id: "drop", addedAt: 2 }));
		await addPageMarks([penMark("bbbb0001", "drop")]);
		expect(await carryPageBookInto("keep", "drop")).toBe(true);
		const [first] = await getPageMarksByBook("keep");
		expect(await carryPageBookInto("keep", "drop")).toBe(true);
		expect(await getPageMarksByBook("keep")).toEqual([first]);
	});
});

describe("a page book whose file was replaced in the storage (LESE-437)", () => {
	const streamed = (overrides: Partial<Book> = {}) =>
		pageBook({
			id: "b",
			fileFormat: "cbz",
			wordCount: 12_000,
			wordPosition: wordPos(4_250),
			updatedAt: 5_000,
			lastRead: 5_000,
			sourceConnectorId: "c1",
			sourcePath: "comics/a.cbz",
			sourceSize: 900,
			...overrides,
		});

	it("counts the new file's pages, waits for its fingerprint and keeps the place", async () => {
		await insert(streamed());
		expect(await adoptReplacedPageFile("b", { pageCount: 8, size: 700 })).toEqual({
			kind: "pages",
			revision: 5_001,
		});
		expect(await getBook("b")).toMatchObject({
			wordCount: 8_000,
			wordPosition: 4_250,
			updatedAt: 5_001,
			lastRead: 5_000,
			sourceSha256: null,
			sourceReplaced: true,
			sourceSize: 700,
		});
		expect((await listUnfingerprintedStorageBooks()).map((b) => b.id)).toEqual(["b"]);
	});

	it("keeps bookmarks and drawings, also those past the new last page", async () => {
		await insert(streamed({ wordPosition: wordPos(11_300) }));
		await addBookmark({ bookId: "b", word: wordPos(11_000) });
		await addPageMarks([{ ...penMark("m", "b"), page: 11 }]);
		await adoptReplacedPageFile("b", { pageCount: 8, size: 700 });
		expect((await getBook("b"))?.wordPosition).toBe(7_000);
		expect((await getBookmarksByBook("b")).map((m) => m.word)).toEqual([11_000]);
		expect((await getPageMarksByBook("b")).map((m) => m.page)).toEqual([11]);
	});

	it("takes a file of the same pages and other bytes without moving the position's revision", async () => {
		await insert(streamed());
		expect(await adoptReplacedPageFile("b", { pageCount: 12, size: 901 })).toEqual({
			kind: "file",
		});
		expect(await getBook("b")).toMatchObject({
			wordPosition: 4_250,
			updatedAt: 5_000,
			sourceSha256: null,
			sourceSize: 901,
		});
	});

	it("only notes the size of the book's own file", async () => {
		await insert(streamed({ sourceSize: null }));
		expect(await adoptReplacedPageFile("b", { pageCount: 12, size: 900 })).toEqual({
			kind: "same",
		});
		expect(await getBook("b")).toMatchObject({ sourceSha256: SHA, sourceSize: 900 });
	});

	it("leaves a deleted book, a word book and a book with a file here alone", async () => {
		await insert(
			streamed({ id: "gone", deleted: true }),
			streamed({ id: "words", positionUnit: "word" }),
			streamed({ id: "kept", filePath: "originals/x.cbz" }),
		);
		for (const id of ["gone", "words", "kept", "none"])
			expect(await adoptReplacedPageFile(id, { pageCount: 8, size: 700 })).toBeNull();
		expect((await getBook("kept"))?.wordCount).toBe(12_000);
	});

	it("refuses a late save of a page the new file does not have, and takes one it has", async () => {
		await insert(streamed({ wordPosition: wordPos(11_300) }));
		await adoptReplacedPageFile("b", { pageCount: 8, size: 700 });
		const late = { contentRev: 1, baseRev: 5_001, occurredAt: 9_000, lastRead: 9_000 };
		await writeReaderPosition("b", { ...late, wordPosition: wordPos(10_000) } as never);
		expect((await getBook("b"))?.wordPosition).toBe(7_000);
		await writeReaderPosition("b", { ...late, wordPosition: wordPos(6_000) } as never);
		expect((await getBook("b"))?.wordPosition).toBe(6_000);
	});
});
