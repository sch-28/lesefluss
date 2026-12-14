import {
	parsePageOptions,
	type SyncBook,
	SyncBookSchema,
	storedPageOptions,
	wordPos,
} from "@lesefluss/core";
import { afterEach, describe, expect, it } from "vitest";
import { makeBook } from "../../../test/book-fixture";
import type { BookContent } from "../../db/schema";
import { buildBookMergeUpdate } from "../book-merge";
import {
	_setServerMovesPlacesForTests,
	_setServerReadsAllOriginalFormatsForTests,
	_setServerTakesPageBooksForTests,
	bookToSync,
	buildBookRowFromServer,
	isPushablePageBook,
} from "../index";

const SHA = "a".repeat(64);
const OPTIONS = { direction: "rtl" as const, coverAlone: true };

const pageBook = (overrides = {}) =>
	makeBook({
		positionUnit: "page",
		wordCount: 200_000,
		wordPosition: wordPos(12_400),
		size: 0,
		sourceSha256: SHA,
		originalSha256: SHA,
		originalFormat: "pdf",
		updatedAt: 1000,
		metadataUpdatedAt: 1000,
		...overrides,
	});

const serverEntry = (overrides: Partial<SyncBook> = {}): SyncBook => ({
	bookId: "deadbeef",
	title: "Local title",
	author: null,
	fileSize: 0,
	wordCount: 200_000,
	wordPosition: 12_400,
	chapterStatus: "fetched",
	deleted: false,
	positionUnit: "page",
	updatedAt: 1000,
	metadataUpdatedAt: 1000,
	...overrides,
});

const pageContent: BookContent = {
	bookId: "deadbeef",
	content: "",
	coverImage: "cover-bytes",
	chapters: null,
	wordIndex: null,
	linkRanges: null,
	markup: null,
} as BookContent;

afterEach(() => {
	_setServerMovesPlacesForTests(false);
	_setServerTakesPageBooksForTests(false);
	_setServerReadsAllOriginalFormatsForTests(false);
});

describe("a page book's sync entry", () => {
	it("carries its unit, fingerprint, format and page options, and the server schema takes it", () => {
		const out = bookToSync(
			pageBook({ pageOptions: JSON.stringify(OPTIONS), pageOptionsUpdatedAt: 900 }),
			pageContent,
		);
		expect(out).toMatchObject({
			positionUnit: "page",
			sourceSha256: SHA,
			originalFormat: "pdf",
			pageOptions: OPTIONS,
			pageOptionsUpdatedAt: 900,
			content: "",
			coverImage: "cover-bytes",
			markup: null,
		});
		expect(SyncBookSchema.safeParse(out).error?.issues).toBeUndefined();
	});

	it("leaves out a malformed fingerprint or format instead of failing the push", () => {
		const out = bookToSync(pageBook({ sourceSha256: "nope", originalFormat: "exe" }));
		expect(out.sourceSha256).toBeUndefined();
		expect(out.originalFormat).toBeUndefined();
		expect(SyncBookSchema.safeParse(out).success).toBe(true);
	});

	it("sends an FB2 original's format only to a server that reads it, never one it would refuse", () => {
		expect(bookToSync(pageBook({ originalFormat: "fb2" })).originalFormat).toBeUndefined();
		_setServerReadsAllOriginalFormatsForTests(true);
		const out = bookToSync(pageBook({ originalFormat: "fb2" }));
		expect(out.originalFormat).toBe("fb2");
		expect(SyncBookSchema.safeParse(out).success).toBe(true);
	});

	it("sends no page options before any were set", () => {
		expect(bookToSync(pageBook())).not.toHaveProperty("pageOptionsUpdatedAt");
	});

	it("sends unreadable page options as nothing, never as a reset of the other devices' options", () => {
		const out = bookToSync(pageBook({ pageOptions: "{not json", pageOptionsUpdatedAt: 900 }));
		expect(out).not.toHaveProperty("pageOptions");
		expect(out).not.toHaveProperty("pageOptionsUpdatedAt");
		const reset = bookToSync(pageBook({ pageOptions: null, pageOptionsUpdatedAt: 900 }));
		expect(reset).toMatchObject({ pageOptions: null, pageOptionsUpdatedAt: 900 });
	});

	it("a word book says word", () => {
		expect(bookToSync(makeBook({ wordCount: 100 })).positionUnit).toBe("word");
	});

	it("C9v: a merged-away tombstone names the book it went into, the schema takes it", () => {
		const out = bookToSync(pageBook({ deleted: true, mergedInto: "cafe0001" }));
		expect(out.mergedInto).toBe("cafe0001");
		expect(SyncBookSchema.parse(out).mergedInto).toBe("cafe0001");
	});

	it("C9w: no other entry names one, a word book's entry stays as it was", () => {
		expect(bookToSync(pageBook({ deleted: true })).mergedInto).toBeUndefined();
		expect(bookToSync(pageBook({ mergedInto: "cafe0001" })).mergedInto).toBeUndefined();
		const words = bookToSync(makeBook({ deleted: true, mergedInto: "cafe0001" }));
		expect(Object.keys(words)).not.toContain("mergedInto");
	});
});

describe("which page books a push carries", () => {
	it("none to a server that does not take page books", () => {
		expect(isPushablePageBook(pageBook())).toBe(false);
		expect(isPushablePageBook(makeBook())).toBe(true);
	});

	it("a well-formed one to a server that does, never one the server would refuse", () => {
		_setServerTakesPageBooksForTests(true);
		expect(isPushablePageBook(pageBook())).toBe(true);
		expect(isPushablePageBook(pageBook({ wordCount: 0 }))).toBe(false);
		expect(isPushablePageBook(pageBook({ wordCount: 1500 }))).toBe(false);
		expect(isPushablePageBook(pageBook({ wordPosition: wordPos(300_000) }))).toBe(false);
	});
});

describe("a page option a newer build added", () => {
	it("arrives from the server, survives a change made here and goes back untouched", () => {
		const newer = { ...OPTIONS, tilt: 3, mode: "wide" };
		const row = buildBookRowFromServer(
			serverEntry({ pageOptions: newer as SyncBook["pageOptions"], pageOptionsUpdatedAt: 900 }),
			"fetched",
		);
		const options = parsePageOptions(row.pageOptions);
		expect(options).toEqual(newer);
		const changed = JSON.stringify(storedPageOptions({ ...(options ?? OPTIONS), rotation: 90 }));
		const out = bookToSync(pageBook({ pageOptions: changed, pageOptionsUpdatedAt: 950 }));
		expect(out.pageOptions).toEqual({ ...newer, rotation: 90 });
		expect(SyncBookSchema.safeParse(out).success).toBe(true);
	});
});

describe("a page book pulled onto another device", () => {
	it("arrives as a page book with the same progress, fingerprint and options", () => {
		const row = buildBookRowFromServer(
			serverEntry({
				sourceSha256: SHA,
				originalFormat: "pdf",
				pageOptions: OPTIONS,
				pageOptionsUpdatedAt: 900,
				finishedAt: 950,
			}),
			"fetched",
		);
		expect(row).toMatchObject({
			positionUnit: "page",
			wordPosition: 12_400,
			wordCount: 200_000,
			sourceSha256: SHA,
			originalFormat: "pdf",
			pageOptions: JSON.stringify(OPTIONS),
			pageOptionsUpdatedAt: 900,
			finishedAt: 950,
		});
	});

	it("from a server without the unit, arrives counting words", () => {
		const { positionUnit, ...older } = serverEntry();
		expect(buildBookRowFromServer(older, "fetched").positionUnit).toBe("word");
	});
});

describe("merging a page book", () => {
	it("takes the later turn", () => {
		const update = buildBookMergeUpdate(
			pageBook(),
			serverEntry({ wordPosition: 40_200, updatedAt: 2000 }),
		);
		expect(update).toMatchObject({ wordPosition: 40_200, updatedAt: 2000 });
	});

	it("keeps a direction change made here while the server is ahead on position", () => {
		const local = pageBook({ pageOptions: JSON.stringify(OPTIONS), pageOptionsUpdatedAt: 1500 });
		const update = buildBookMergeUpdate(
			local,
			serverEntry({
				wordPosition: 40_200,
				updatedAt: 2000,
				pageOptions: { direction: "ltr", coverAlone: false },
				pageOptionsUpdatedAt: 1200,
			}),
		);
		expect(update?.wordPosition).toBe(40_200);
		expect(update).not.toHaveProperty("pageOptions");
	});

	it("takes a direction change made on the device behind on position", () => {
		const update = buildBookMergeUpdate(
			pageBook({ wordPosition: wordPos(40_200), updatedAt: 3000, pageOptionsUpdatedAt: 1000 }),
			serverEntry({ updatedAt: 2000, pageOptions: OPTIONS, pageOptionsUpdatedAt: 2500 }),
		);
		expect(update).not.toHaveProperty("wordPosition");
		expect(update).toMatchObject({
			pageOptions: JSON.stringify(OPTIONS),
			pageOptionsUpdatedAt: 2500,
		});
	});

	it("Offset goes out with the options, and a remote Offset change never moves the position", () => {
		const offset = { ...OPTIONS, offset: true };
		const out = bookToSync(
			pageBook({ pageOptions: JSON.stringify(offset), pageOptionsUpdatedAt: 900 }),
			pageContent,
		);
		expect(out.pageOptions).toEqual(offset);
		expect(SyncBookSchema.safeParse(out).error?.issues).toBeUndefined();
		const update = buildBookMergeUpdate(
			pageBook({ pageOptions: JSON.stringify(OPTIONS), pageOptionsUpdatedAt: 900 }),
			serverEntry({ pageOptions: offset, pageOptionsUpdatedAt: 2500 }),
		);
		expect(update).not.toHaveProperty("wordPosition");
		expect(update).toMatchObject({ pageOptions: JSON.stringify(offset) });
	});

	it("never takes a word position for a page book", () => {
		const update = buildBookMergeUpdate(
			pageBook(),
			serverEntry({ positionUnit: "word", wordPosition: 90, wordCount: 100, updatedAt: 5000 }),
		);
		expect(update?.wordPosition).toBeUndefined();
		expect(update?.positionUnit).toBeUndefined();
		const { positionUnit, ...older } = serverEntry({ wordPosition: 90, updatedAt: 5000 });
		expect(buildBookMergeUpdate(pageBook(), older)?.wordPosition).toBeUndefined();
	});

	it("never takes a page position for a book with text, nor turns it into a page book", () => {
		const update = buildBookMergeUpdate(
			makeBook({ size: 5000, wordCount: 1000, updatedAt: 1000 }),
			serverEntry({ updatedAt: 5000 }),
		);
		expect(update?.wordPosition).toBeUndefined();
		expect(update?.wordCount).toBeUndefined();
		expect(update?.positionUnit).toBeUndefined();
	});

	it("turns a textless row stored as words into the page book the server holds", () => {
		const update = buildBookMergeUpdate(
			pageBook({ positionUnit: "word", updatedAt: 1000 }),
			serverEntry({ wordPosition: 20_000, updatedAt: 2000 }),
		);
		expect(update).toMatchObject({ positionUnit: "page", wordPosition: 20_000 });
	});

	it("fills a missing fingerprint and format once and never changes one", () => {
		const fill = buildBookMergeUpdate(
			pageBook({ sourceSha256: null, originalFormat: null }),
			serverEntry({ sourceSha256: SHA, originalFormat: "pdf" }),
		);
		expect(fill).toMatchObject({ sourceSha256: SHA, originalFormat: "pdf" });
		const keep = buildBookMergeUpdate(
			pageBook(),
			serverEntry({ sourceSha256: "b".repeat(64), originalFormat: "cbz" }),
		);
		expect(keep?.sourceSha256).toBeUndefined();
		expect(keep?.originalFormat).toBeUndefined();
	});

	it("an older server's entry without the fields clears none of them", () => {
		const local = pageBook({ pageOptions: JSON.stringify(OPTIONS), pageOptionsUpdatedAt: 900 });
		const { positionUnit, ...older } = serverEntry({ updatedAt: 5000, metadataUpdatedAt: 5000 });
		const update = buildBookMergeUpdate(local, older);
		for (const key of ["positionUnit", "sourceSha256", "originalFormat", "pageOptions"] as const) {
			expect(update?.[key]).toBeUndefined();
		}
	});
});

describe("a moved book's place in its sync entry (LESE-397.3)", () => {
	const moved = { sourceConnectorId: "c0ffee02", sourcePath: "books/1.cbz", placeUpdatedAt: 500 };

	it("sends the move's revision only to a server that keeps moves", () => {
		expect(bookToSync(pageBook(moved))).not.toHaveProperty("placeUpdatedAt");
		_setServerMovesPlacesForTests(true);
		expect(bookToSync(pageBook(moved))).toMatchObject(moved);
		expect(
			bookToSync(pageBook({ sourceConnectorId: null, sourcePath: null, placeUpdatedAt: 500 })),
		).toMatchObject({ sourceConnectorId: null, sourcePath: null, placeUpdatedAt: 500 });
	});

	it("never sends a revision for a book never moved, or for a copy", () => {
		_setServerMovesPlacesForTests(true);
		expect(bookToSync(pageBook({ ...moved, placeUpdatedAt: 0 }))).not.toHaveProperty(
			"placeUpdatedAt",
		);
		expect(bookToSync(pageBook({ ...moved, isCopy: true }))).not.toHaveProperty("placeUpdatedAt");
	});
});
