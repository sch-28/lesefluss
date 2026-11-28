// @vitest-environment node
import { createHash } from "node:crypto";
import { wordPos } from "@lesefluss/core";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeBook } from "../../../test/book-fixture";
import { createTestDb } from "../../db/__tests__/test-db";
import { type Book, books } from "../../db/schema";

const { db, raw, close } = createTestDb();
vi.mock("../../db/index", () => ({
	get db() {
		return db;
	},
}));
afterAll(close);

vi.mock("@capacitor/core", () => ({
	Capacitor: { isNativePlatform: () => false, getPlatform: () => "web" },
	registerPlugin: () => ({}),
}));
vi.mock("@capacitor/filesystem", () => ({ Directory: { Data: "DATA" }, Filesystem: {} }));
vi.mock("../../telemetry", () => ({ reportEvent: vi.fn(), errorMessage: String }));

const originals = vi.hoisted(() => ({
	kept: [] as string[],
	released: [] as string[],
}));
vi.mock("../../originals", async () => {
	const sha = async (bytes: ArrayBuffer) =>
		createHash("sha256").update(new Uint8Array(bytes)).digest("hex");
	const kept = (sha256: string, ext: string) => {
		const filePath = `originals/${sha256}.${ext}`;
		originals.kept.push(filePath);
		return { filePath, sha256, name: `${sha256}.${ext}`, done: () => {} };
	};
	return {
		platformBackend: () => ({}),
		canKeepOriginals: () => true,
		sha256OfBytes: sha,
		keepOriginal: async (bytes: ArrayBuffer, ext: string) => kept(await sha(bytes), ext),
		adoptPart: async (part: { sha256: string }, ext: string) => kept(part.sha256, ext),
		releaseOriginal: async (filePath: string) => {
			originals.released.push(filePath);
		},
	};
});
vi.mock("../../originals/stream", () => ({ freeBytes: async () => null }));
const parsed = vi.hoisted(() => ({ parsePickedFile: vi.fn() }));
vi.mock("../stored", async (importOriginal) => ({
	...(await importOriginal<typeof import("../stored")>()),
	parsePickedFile: parsed.parsePickedFile,
}));

const {
	addFileToPageBook,
	attachImportToPageBook,
	findCopyForImport,
	findPageBookForImport,
	mergePageBooks,
} = await import("../page-book-link");
const { getBook } = await import("../../db/queries/books");
const { addBookmark, getBookmarksByBook } = await import("../../db/queries/bookmarks");

const bytesOf = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer;
const SCAN = bytesOf("%PDF scanned atlas");
const SHA = createHash("sha256").update(new Uint8Array(SCAN)).digest("hex");

const pageBook = (overrides: Partial<Book> = {}) =>
	makeBook({
		id: "atlas",
		fileFormat: "pdf",
		positionUnit: "page",
		sourceSha256: SHA,
		wordCount: 120_000,
		wordPosition: wordPos(64_000),
		updatedAt: 500,
		...overrides,
	});

const small = (bytes: ArrayBuffer) => ({
	name: "atlas.pdf",
	size: bytes.byteLength,
	readWhole: async () => bytes,
	copyInto: vi.fn(),
});

const large = (sha256: string) => {
	const part = { sha256, size: 300_000_000, commit: vi.fn(), discard: vi.fn(async () => {}) };
	return {
		part,
		picked: {
			name: "atlas.pdf",
			size: part.size,
			readWhole: vi.fn(),
			copyInto: vi.fn(async () => part),
		},
	};
};

beforeEach(() => {
	raw.exec("DELETE FROM books");
	raw.exec("DELETE FROM bookmarks");
	originals.kept = [];
	originals.released = [];
});

describe("Add the file on a page book without one", () => {
	it("attaches the same file and keeps the place", async () => {
		await db.insert(books).values(pageBook());
		expect(await addFileToPageBook(pageBook(), small(SCAN))).toBe("attached");
		expect(await getBook("atlas")).toMatchObject({
			filePath: `originals/${SHA}.pdf`,
			wordPosition: 64_000,
			updatedAt: 500,
		});
	});

	it("refuses a different file and keeps nothing of it", async () => {
		await db.insert(books).values(pageBook());
		expect(await addFileToPageBook(pageBook(), small(bytesOf("another scan")))).toBe("different");
		expect(originals.kept).toEqual([]);
		expect((await getBook("atlas"))?.filePath).toBeNull();
	});

	it("drops a copied large file that is not this book", async () => {
		await db.insert(books).values(pageBook());
		const { part, picked } = large("f".repeat(64));
		expect(await addFileToPageBook(pageBook(), picked)).toBe("different");
		expect(part.discard).toHaveBeenCalled();
		expect(originals.kept).toEqual([]);
	});

	it("attaches a copied large file with the book's fingerprint", async () => {
		await db.insert(books).values(pageBook());
		const { picked } = large(SHA);
		expect(await addFileToPageBook(pageBook(), picked)).toBe("attached");
		expect((await getBook("atlas"))?.filePath).toBe(`originals/${SHA}.pdf`);
	});

	it("says the book is gone when it was deleted meanwhile, and releases the file", async () => {
		await db.insert(books).values(pageBook({ deleted: true }));
		expect(await addFileToPageBook(pageBook(), small(SCAN))).toBe("gone");
		expect(originals.released).toEqual([`originals/${SHA}.pdf`]);
	});
});

describe("LESE-305: Add the file on a page book an older import left without its fingerprint", () => {
	const halfMade = (overrides: Partial<Book> = {}) =>
		pageBook({ sourceSha256: null, originalFormat: null, ...overrides });
	const parsedAs = (pageCount: number, fileFormat: "pdf" | "cbz" = "pdf") => {
		const cleanup = vi.fn();
		parsed.parsePickedFile.mockResolvedValueOnce({
			payload: {
				title: "Atlas",
				content: "",
				fileFormat,
				pageCount,
				original: { bytes: SCAN, extension: fileFormat },
			},
			extras: {},
			cleanup,
		});
		return cleanup;
	};

	it("completes the book with a file of its page count and format, keeping place and bookmarks", async () => {
		await db.insert(books).values(halfMade());
		await addBookmark({ bookId: "atlas", word: wordPos(50_000) });
		const cleanup = parsedAs(120);
		expect(await addFileToPageBook(halfMade(), small(SCAN))).toBe("attached");
		expect(await getBook("atlas")).toMatchObject({
			filePath: `originals/${SHA}.pdf`,
			originalSha256: SHA,
			sourceSha256: SHA,
			wordPosition: 64_000,
			updatedAt: 500,
			deleted: false,
		});
		expect((await getBookmarksByBook("atlas")).map((b) => b.word)).toEqual([50_000]);
		expect(cleanup).toHaveBeenCalled();
	});

	it("refuses a file of another page count or format and keeps nothing of it", async () => {
		await db.insert(books).values(halfMade());
		const otherCount = parsedAs(119);
		expect(await addFileToPageBook(halfMade(), small(SCAN))).toBe("different");
		parsedAs(120, "cbz");
		expect(await addFileToPageBook(halfMade(), small(SCAN))).toBe("different");
		expect(originals.kept).toEqual([]);
		expect(otherCount).toHaveBeenCalled();
		expect(await getBook("atlas")).toMatchObject({ filePath: null, sourceSha256: null });
	});

	it("completes the same book pulled to another device, whose row knows no format, and deletes nothing", async () => {
		const pulled = halfMade({ fileFormat: "txt" });
		await db.insert(books).values(pulled);
		parsedAs(120);
		expect(await addFileToPageBook(pulled, small(SCAN))).toBe("attached");
		expect(raw.prepare("SELECT count(*) AS n FROM books WHERE deleted = 0").get()).toEqual({
			n: 1,
		});
		expect(await getBook("atlas")).toMatchObject({ sourceSha256: SHA, wordPosition: 64_000 });
	});

	it("refuses when a fingerprint synced in meanwhile, and releases the file", async () => {
		await db.insert(books).values(halfMade({ sourceSha256: "b".repeat(64) }));
		parsedAs(120);
		expect(await addFileToPageBook(halfMade(), small(SCAN))).toBe("gone");
		expect(originals.released).toEqual([`originals/${SHA}.pdf`]);
		expect((await getBook("atlas"))?.sourceSha256).toBe("b".repeat(64));
	});

	it("says a CBR is for the Android app, even when the parse refuses it before any await", async () => {
		await db.insert(books).values(halfMade({ fileFormat: "cbz" }));
		parsed.parsePickedFile.mockImplementationOnce(() => {
			throw new Error("CBR_UNSUPPORTED");
		});
		await expect(addFileToPageBook(halfMade(), small(SCAN))).rejects.toThrow(
			"CBR_FILE_ANDROID_ONLY",
		);
	});
});

describe("Add the file on a comic converted from a CBR", () => {
	const CBR_SHA = "c".repeat(64);
	const CBZ_SHA = "d".repeat(64);
	const comic = () => pageBook({ fileFormat: "cbz", originalFormat: "cbz", sourceSha256: CBR_SHA });
	const cbr = (sourceSha256: string) => {
		const part = {
			sha256: CBZ_SHA,
			sourceSha256,
			size: 5000,
			commit: vi.fn(),
			discard: vi.fn(async () => {}),
		};
		return {
			part,
			picked: {
				name: "Saga.cbr",
				size: 4000,
				readWhole: vi.fn(),
				copyInto: vi.fn(),
				convertCbr: vi.fn(async () => part),
			},
		};
	};

	it("converts the picked .cbr and attaches the CBZ when the .cbr is the book's source", async () => {
		await db.insert(books).values(comic());
		const { picked } = cbr(CBR_SHA);
		expect(await addFileToPageBook(comic(), picked)).toBe("attached");
		expect(picked.readWhole).not.toHaveBeenCalled();
		expect((await getBook("atlas"))?.filePath).toBe(`originals/${CBZ_SHA}.cbz`);
	});

	it("drops the converted CBZ of another .cbr", async () => {
		await db.insert(books).values(comic());
		const { part, picked } = cbr("e".repeat(64));
		expect(await addFileToPageBook(comic(), picked)).toBe("different");
		expect(part.discard).toHaveBeenCalled();
		expect(originals.kept).toEqual([]);
	});

	it("converts nothing for a book that is not a comic, and sends the web to the Android app, not to a CBZ", async () => {
		const { picked } = cbr(CBR_SHA);
		expect(await addFileToPageBook(pageBook(), picked)).toBe("different");
		expect(picked.convertCbr).not.toHaveBeenCalled();
		await expect(addFileToPageBook(comic(), { ...picked, convertCbr: undefined })).rejects.toThrow(
			"CBR_FILE_ANDROID_ONLY",
		);
	});
});

describe("a normal import of a synced page book's file", () => {
	const staged = (bytes: ArrayBuffer) => ({
		payload: {
			title: "Atlas",
			content: "",
			fileFormat: "pdf" as const,
			pageCount: 120,
			original: { bytes, extension: "pdf" },
		},
		extras: {},
	});

	it("finds the book and attaches the file to it instead of adding a copy", async () => {
		await db.insert(books).values(pageBook());
		const match = await findPageBookForImport(staged(SCAN));
		expect(match?.id).toBe("atlas");
		if (!match) return;
		expect(await attachImportToPageBook(match, staged(SCAN))).toBe("attached");
		expect(raw.prepare("SELECT count(*) AS n FROM books").get()).toEqual({ n: 1 });
		expect((await getBook("atlas"))?.wordPosition).toBe(64_000);
	});

	it("finds nothing for a deleted book or another file", async () => {
		await db.insert(books).values(pageBook({ deleted: true }));
		expect(await findPageBookForImport(staged(SCAN))).toBeNull();
		await db.insert(books).values(pageBook({ id: "other" }));
		expect(await findPageBookForImport(staged(bytesOf("another scan")))).toBeNull();
	});
});

describe("a text PDF picked again (LESE-310)", () => {
	it("is a copy of the book of words that already has its file", async () => {
		await db
			.insert(books)
			.values(pageBook({ id: "text", positionUnit: "word", filePath: `originals/${SHA}.pdf` }));
		const staged = {
			payload: {
				title: "Atlas",
				content: "words of the atlas",
				fileFormat: "pdf" as const,
				original: { bytes: SCAN, extension: "pdf" },
			},
			extras: {},
		};
		expect((await findCopyForImport(staged))?.id).toBe("text");
		expect(
			await findCopyForImport({ ...staged, payload: { ...staged.payload, original: undefined } }),
		).toBeNull();
	});
});

describe("the same .cbr imported on a second device", () => {
	const CBR_SHA = "c".repeat(64);
	const FIRST_CBZ = "d".repeat(64);
	const SECOND_CBZ = "e".repeat(64);
	// What a pull makes of the first device's book: the .cbr's fingerprint, no file here.
	const synced = (overrides: Partial<Book> = {}) =>
		pageBook({ fileFormat: "txt", originalFormat: "cbz", sourceSha256: CBR_SHA, ...overrides });
	const converted = (cbzSha: string, sourceSha256?: string) => ({
		payload: { title: "Saga", content: "", fileFormat: "cbz" as const, pageCount: 120 },
		extras: {},
		stored: {
			filePath: `originals/${cbzSha}.cbz`,
			sha256: cbzSha,
			format: "cbz",
			...(sourceSha256 && { sourceSha256 }),
		},
	});

	it("links up by the .cbr's fingerprint although its own CBZ differs, and keeps the synced page", async () => {
		await db.insert(books).values(synced());
		const staged = converted(SECOND_CBZ, CBR_SHA);
		const match = await findPageBookForImport(staged);
		expect(match?.id).toBe("atlas");
		if (!match) return;
		expect(await attachImportToPageBook(match, staged)).toBe("attached");
		expect(raw.prepare("SELECT count(*) AS n FROM books").get()).toEqual({ n: 1 });
		expect(await getBook("atlas")).toMatchObject({
			filePath: `originals/${SECOND_CBZ}.cbz`,
			originalSha256: SECOND_CBZ,
			sourceSha256: CBR_SHA,
			wordPosition: 64_000,
			updatedAt: 500,
		});
	});

	it("does not link a CBZ to the book of a CBR, even one with the first device's CBZ bytes", async () => {
		await db.insert(books).values(synced({ originalSha256: FIRST_CBZ }));
		expect(await findPageBookForImport(converted(FIRST_CBZ))).toBeNull();
	});
});

describe("Keep one", () => {
	it("keeps the further place and both bookmark lists, and deletes the other entry", async () => {
		const keep = pageBook({ id: "keep", addedAt: 1, wordPosition: wordPos(2_000) });
		const drop = pageBook({ id: "drop", addedAt: 2, wordPosition: wordPos(64_000) });
		await db.insert(books).values([keep, drop]);
		await addBookmark({ bookId: "keep", word: wordPos(1_000) });
		await addBookmark({ bookId: "drop", word: wordPos(50_000) });
		expect(await mergePageBooks({ keep, drop })).toBe(true);
		expect((await getBook("keep"))?.wordPosition).toBe(64_000);
		expect((await getBook("drop"))?.deleted).toBe(true);
		expect((await getBookmarksByBook("keep")).map((b) => b.word)).toEqual([1_000, 50_000]);
		expect(await getBookmarksByBook("drop")).toEqual([]);
	});

	it("puts the kept book in every collection the removed one was in", async () => {
		const { createCollection, addBooksToCollection, getCollectionIdsForBook } = await import(
			"../../db/queries/collections"
		);
		const keep = pageBook({ id: "keep", addedAt: 1 });
		const drop = pageBook({ id: "drop", addedAt: 2 });
		await db.insert(books).values([keep, drop]);
		const atlases = await createCollection("Atlases");
		const maps = await createCollection("Maps");
		await addBooksToCollection(atlases.id, ["drop"]);
		await addBooksToCollection(maps.id, ["keep", "drop"]);
		expect(await mergePageBooks({ keep, drop })).toBe(true);
		expect((await getCollectionIdsForBook("keep")).sort()).toEqual([atlases.id, maps.id].sort());
	});

	it("C9v: marks the deleted entry with the book it went into", async () => {
		const keep = pageBook({ id: "keep", addedAt: 1 });
		const drop = pageBook({ id: "drop", addedAt: 2 });
		await db.insert(books).values([keep, drop]);
		expect(await mergePageBooks({ keep, drop })).toBe(true);
		expect(await getBook("drop")).toMatchObject({ deleted: true, mergedInto: "keep" });
		expect((await getBook("keep"))?.mergedInto).toBeNull();
	});
});
