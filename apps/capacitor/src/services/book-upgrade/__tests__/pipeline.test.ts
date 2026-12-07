// @vitest-environment node
import { createHash } from "node:crypto";
import type { BookPayload } from "@lesefluss/book-import";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "../../db/__tests__/test-db";

const { db, raw, close } = createTestDb();
vi.mock("../../db/index", () => ({
	get db() {
		return db;
	},
}));
afterAll(close);

let isNative = true;
vi.mock("@capacitor/core", () => ({
	Capacitor: { isNativePlatform: () => isNative, getPlatform: () => "web" },
}));
const fs = vi.hoisted(() => ({
	mkdir: vi.fn(async () => {}),
	writeFile: vi.fn(async () => {}),
	appendFile: vi.fn(async () => {}),
	deleteFile: vi.fn(async () => {}),
	rename: vi.fn(async () => {}),
	stat: vi.fn(async () => {
		throw new Error("absent");
	}),
}));
vi.mock("@capacitor/filesystem", () => ({ Directory: { Data: "DATA" }, Filesystem: fs }));
const reparsed = vi.hoisted(() => ({ payload: null as unknown }));
vi.mock("@lesefluss/book-import", async (importOriginal) => ({
	...(await importOriginal<typeof import("@lesefluss/book-import")>()),
	runImportPipeline: vi.fn(async () => reparsed.payload),
}));
vi.mock("../../book-import/sources/read-file", () => ({
	readOriginalFile: vi.fn(async () => new ArrayBuffer(4)),
}));
vi.mock("../../book-import/store-images", () => ({
	storeBookImages: vi.fn(async () => 1),
	patchCachedAnchors: vi.fn(),
}));
vi.mock("../../telemetry", () => ({
	reportEvent: vi.fn(),
	errorMessage: (e: unknown) => String(e),
}));
vi.mock("../../sync", () => ({ pushRevision: vi.fn() }));
vi.mock("../../sync/session", () => ({ isSyncReady: async () => false }));
vi.mock("../../query-client", () => ({
	queryClient: { setQueryData: vi.fn(), invalidateQueries: vi.fn() },
}));

const { BOOK_FORMAT_IMPORTER_VERSION, IMPORTER_VERSION } = await import("@lesefluss/book-import");
const {
	findUpgradeTarget,
	runUpgradePipeline,
	upgradeFromCatalog,
	upgradeFromReimport,
	upgradeOnOpen,
	wantsUpgradeOnOpen,
} = await import("../index");
const { saveOriginalFile } = await import("../../book-import/commit");
const { queries } = await import("../../db/queries");
const { addBookWithContent, deleteBook, getBook, getBookContent } = await import(
	"../../db/queries/books"
);
const { patchCachedAnchors, storeBookImages } = await import("../../book-import/store-images");
const { reportEvent } = await import("../../telemetry");

/** Where `payload()`'s three zero bytes land: their SHA-256, the store's name. */
const STORED_PATH = `originals/${createHash("sha256").update(Buffer.alloc(3)).digest("hex")}.epub`;

const PARAGRAPHS = [
	"# One",
	"It was a bright cold day in April and the clocks were striking thirteen while the wind blew dust along the empty street outside the old station.",
	"Winston slipped quickly through the glass doors of the building, though not quickly enough to keep a swirl of gritty dust from entering along with him.",
	"The hallway smelt of boiled cabbage and old rag mats, and at one end of it a coloured poster, too large for indoor display, had been tacked to the wall.",
];
const CONTENT = PARAGRAPHS.join("\n\n");
const SECOND = CONTENT.indexOf("Winston");
/** A later edition: a few words changed, one added, the line breaks reflowed. */
const NEAR = CONTENT.replace("bright cold", "bright, cold")
	.replace("slipped quickly", "slipped swiftly")
	.replace("old rag mats", "old rag mats indeed")
	.replace("\n\nThe hallway", "\n\n\nThe hallway");
const OTHER = Array.from({ length: 80 }, (_, i) => `different${i}`).join(" ");

const IMAGE = {
	key: "/i/a.png",
	mime: "image/png",
	dataUrl: "data:image/png;base64,QUJD",
	width: 1,
	height: 1,
	isLineArt: false,
};

function payload(overrides: Partial<BookPayload> = {}): BookPayload {
	const content = overrides.content ?? CONTENT;
	return {
		title: "Pictures",
		fileFormat: "epub",
		content,
		images: [IMAGE],
		imageAnchors: [{ key: "/i/a.png", alt: "", startByte: content.indexOf("Winston") }],
		original: { bytes: new ArrayBuffer(3), extension: "epub" },
		...overrides,
	};
}

/** A book as the sync pull writes it: text only, no original file. */
function syncedBook(id: string, content: string, overrides: Record<string, unknown> = {}) {
	return {
		id,
		title: "Pictures",
		fileFormat: "txt",
		filePath: null,
		size: Buffer.byteLength(content),
		isActive: false,
		addedAt: 1,
		updatedAt: 1,
		metadataUpdatedAt: 1,
		...overrides,
	};
}

const seed = (id: string, content = CONTENT, overrides: Record<string, unknown> = {}) =>
	addBookWithContent(syncedBook(id, content, overrides), content, null, null, null, null);

/** Everything the pipeline must leave alone: text, numbering and what is anchored to words. */
function wordSnapshot(id: string) {
	const one = (sql: string) => raw.prepare(sql).get(id);
	const all = (sql: string) => raw.prepare(sql).all(id);
	return {
		book: one(
			"SELECT word_position, word_count, size, tokenizer_version, content_rev, content_hash, updated_at, metadata_updated_at, deleted FROM books WHERE id = ?",
		),
		content: one(
			"SELECT content, word_index, chapters, link_ranges, markup FROM book_content WHERE book_id = ?",
		),
		highlights: all("SELECT * FROM highlights WHERE book_id = ? ORDER BY id"),
		bookmarks: all("SELECT * FROM bookmarks WHERE book_id = ? ORDER BY id"),
		sessions: all("SELECT * FROM reading_sessions WHERE book_id = ? ORDER BY id"),
	};
}

function seedReading(id: string) {
	raw.exec(
		`UPDATE books SET word_position = 30, updated_at = 500, metadata_updated_at = 400, content_hash = 'h1' WHERE id = '${id}'`,
	);
	raw.exec(
		`INSERT INTO highlights (id, book_id, start_word, end_word, created_at, updated_at) VALUES ('${id}-h', '${id}', 12, 15, 1, 1)`,
	);
	raw.exec(
		`INSERT INTO bookmarks (id, book_id, word, created_at, updated_at) VALUES ('${id}-b', '${id}', 40, 1, 1)`,
	);
	raw.exec(
		`INSERT INTO reading_sessions (id, book_id, mode, started_at, ended_at, duration_ms, words_read, start_word, end_word, updated_at) VALUES ('${id}-s', '${id}', 'scroll', 1, 2, 1, 30, 0, 30, 1)`,
	);
	return wordSnapshot(id);
}

const anchorsOf = async (id: string) =>
	JSON.parse((await getBookContent(id))?.imageAnchors ?? "null");
async function wordAt(text: string, byte: number) {
	const { WordIndex } = await import("@lesefluss/core");
	return WordIndex.build(text).wordAtOrAfter(byte);
}
async function bookOf(id: string) {
	const book = await getBook(id);
	if (!book) throw new Error(`no book ${id}`);
	return book;
}
const upgradeEvents = () =>
	vi
		.mocked(reportEvent)
		.mock.calls.filter(([type]) => type === "book_upgrade")
		.map(([, opts]) => (opts as { extra: Record<string, unknown> }).extra);

beforeEach(() => {
	isNative = true;
	raw.exec(
		"DELETE FROM book_images; DELETE FROM book_content; DELETE FROM books; DELETE FROM highlights; DELETE FROM bookmarks; DELETE FROM reading_sessions;",
	);
	vi.mocked(storeBookImages).mockClear();
	vi.mocked(patchCachedAnchors).mockClear();
	vi.mocked(reportEvent).mockClear();
	fs.writeFile.mockReset().mockResolvedValue(undefined);
	vi.restoreAllMocks();
});

describe("findUpgradeTarget", () => {
	it("finds the synced book with the same text by checksum", async () => {
		await seed("s1");
		const target = await findUpgradeTarget(payload());
		expect(target?.book.id).toBe("s1");
		expect(target?.match.path).toBe("checksum");
	});

	it("recognises a file that differs in a few words and whitespace", async () => {
		await seed("s1");
		const target = await findUpgradeTarget(payload({ content: NEAR }));
		expect(target?.book.id).toBe("s1");
		expect(target?.match.path).toBe("alignment");
	});

	it("refuses a file too different from the book of the same title", async () => {
		await seed("s1");
		expect(await findUpgradeTarget(payload({ content: OTHER }))).toBeNull();
		expect(upgradeEvents()).toEqual([
			expect.objectContaining({ trigger: "reimport", outcome: "refused", path: "alignment" }),
		]);
	});

	it("ignores books that already have their original file", async () => {
		await seed("s2", CONTENT, { filePath: "books/s2.epub" });
		expect(await findUpgradeTarget(payload())).toBeNull();
	});

	it("aligns only same-size or same-title books, never the whole library", async () => {
		await seed("s3", CONTENT.replace("April", "Aprel"), { title: "Other" });
		await seed("s4", "short", { size: 5, title: "Short" });
		const read = vi.spyOn(queries, "getBookContent");
		expect(await findUpgradeTarget(payload())).toBeNull();
		expect(read.mock.calls.map(([id]) => id)).toEqual(["s3"]);
	});

	it("never offers a page EPUB to a book, nor a text EPUB to a page book", async () => {
		await seed("pb", "", { size: 0, wordCount: 0, positionUnit: "page", fileFormat: "cbz" });
		const pages = payload({ content: "", images: [], imageAnchors: [], pageCount: 4 });
		expect(await findUpgradeTarget(pages)).toBeNull();
		expect(await findUpgradeTarget(payload())).toBeNull();
	});

	it("falls back to the word count for a legacy row without a size", async () => {
		await seed("s5", CONTENT, { size: 0, title: "Renamed" });
		await seed("s6", "one two three", { size: 0, title: "Three" });
		const read = vi.spyOn(queries, "getBookContent");
		expect((await findUpgradeTarget(payload()))?.book.id).toBe("s5");
		expect(read.mock.calls.map(([id]) => id)).toEqual(["s5"]);
	});

	it("skips a deleted book and a book whose file copy is still being written", async () => {
		await seed("s7");
		await deleteBook("s7");
		expect(await findUpgradeTarget(payload())).toBeNull();

		await seed("s8");
		let finishWrite = () => {};
		fs.writeFile.mockImplementationOnce(() => new Promise<void>((r) => (finishWrite = r)));
		const saving = saveOriginalFile("s8", { bytes: new ArrayBuffer(3), extension: "epub" });
		expect(await findUpgradeTarget(payload())).toBeNull();
		await vi.waitFor(() => expect(fs.writeFile).toHaveBeenCalled());
		finishWrite();
		await saving;
	});

	it("only ever attaches EPUBs", async () => {
		await seed("s9");
		expect(await findUpgradeTarget(payload({ fileFormat: "txt" }))).toBeNull();
	});

	it("on a web build without OPFS does not offer a book that already has images", async () => {
		isNative = false;
		await seed("s10");
		const anchors = JSON.stringify([{ word: 1, key: "/i/a.png", alt: "" }]);
		raw.exec(`UPDATE book_content SET image_anchors = '${anchors}' WHERE book_id = 's10'`);
		expect(await findUpgradeTarget(payload())).toBeNull();
		raw.exec("UPDATE book_content SET image_anchors = '[]' WHERE book_id = 's10'");
		expect((await findUpgradeTarget(payload()))?.book.id).toBe("s10");
	});
});

describe("re-import trigger", () => {
	async function reimport(file: BookPayload) {
		const target = await findUpgradeTarget(file);
		if (!target) throw new Error("no target");
		return upgradeFromReimport(target, file, { awaitBackgroundWork: true });
	}

	it("attaches the original and adds images without touching words or progress", async () => {
		await seed("a1");
		const before = seedReading("a1");

		const result = await reimport(payload());

		expect(result).toMatchObject({ outcome: "upgraded", path: "checksum", fileCopyFailed: false });
		const anchors = [{ word: await wordAt(CONTENT, SECOND), key: "/i/a.png", alt: "" }];
		expect(await anchorsOf("a1")).toEqual(anchors);
		expect(patchCachedAnchors).toHaveBeenCalledWith("a1", JSON.stringify(anchors));
		expect(storeBookImages).toHaveBeenCalledWith("a1", [IMAGE], "book_images_attach_error");
		const book = await getBook("a1");
		expect(book?.filePath).toBe(STORED_PATH);
		expect(book?.originalSha256).toBe(STORED_PATH.slice("originals/".length, -".epub".length));
		expect(book?.fileFormat).toBe("epub");
		expect(book?.upgradeImporterVersion).toBe(IMPORTER_VERSION);
		expect(wordSnapshot("a1")).toEqual(before);
		expect(upgradeEvents()).toEqual([
			{ trigger: "reimport", outcome: "upgraded", path: "checksum", shared: 1, reason: null },
		]);
	});

	it("places the images of a near-match on the stored words", async () => {
		await seed("a2");
		const before = seedReading("a2");

		const result = await reimport(payload({ content: NEAR }));

		expect(result).toMatchObject({ outcome: "upgraded", path: "alignment" });
		// "Winston" is unchanged, so its stored word gets the figure.
		expect(await anchorsOf("a2")).toEqual([
			{ word: await wordAt(CONTENT, SECOND), key: "/i/a.png", alt: "" },
		]);
		expect(wordSnapshot("a2")).toEqual(before);
		expect(upgradeEvents()[0]).toMatchObject({ path: "alignment", outcome: "upgraded" });
	});

	it("keeps the images and reports when the file copy fails", async () => {
		await seed("a3");
		fs.writeFile.mockRejectedValueOnce(new Error("disk full"));
		const result = await reimport(payload());
		expect(result).toMatchObject({ outcome: "upgraded", fileCopyFailed: true });
		expect(reportEvent).toHaveBeenCalledWith("book_original_attach_error");
		expect(await anchorsOf("a3")).toHaveLength(1);
		const book = await getBook("a3");
		expect(book?.filePath).toBeNull();
		expect(book?.fileFormat).toBe("txt");
	});

	it("skips the file copy on a web build without OPFS and still writes anchors", async () => {
		isNative = false;
		await seed("a4");
		await reimport(payload());
		expect(await anchorsOf("a4")).toHaveLength(1);
		expect(fs.writeFile).not.toHaveBeenCalled();
		expect((await getBook("a4"))?.filePath).toBeNull();
	});

	it("gives a book checked as image-free the images of a re-imported edition", async () => {
		await seed("a10");
		raw.exec("UPDATE book_content SET image_anchors = '[]' WHERE book_id = 'a10'");
		await reimport(payload());
		expect(await anchorsOf("a10")).toHaveLength(1);
		expect(storeBookImages).toHaveBeenCalledWith("a10", [IMAGE], "book_images_attach_error");
	});

	it("marks a book without images as checked and stores nothing", async () => {
		await seed("a5");
		await reimport(payload({ images: [], imageAnchors: [] }));
		expect((await getBookContent("a5"))?.imageAnchors).toBe("[]");
		expect(storeBookImages).not.toHaveBeenCalled();
	});

	it("puts an image in trailing text the book lacks at the end of the book", async () => {
		await seed("a9");
		const longer = `${CONTENT}\n\nColophon set in a typeface nobody remembers.`;
		await reimport(
			payload({
				content: longer,
				imageAnchors: [{ key: "/i/a.png", alt: "", startByte: longer.indexOf("Colophon") }],
			}),
		);
		const { WordIndex } = await import("@lesefluss/core");
		expect(await anchorsOf("a9")).toEqual([
			{ word: WordIndex.build(CONTENT).wordCount, key: "/i/a.png", alt: "" },
		]);
	});

	it("keeps anchors the book already has", async () => {
		await seed("a6");
		const own = JSON.stringify([{ word: 2, key: "/own.png", alt: "" }]);
		raw.exec(`UPDATE book_content SET image_anchors = '${own}' WHERE book_id = 'a6'`);
		await reimport(payload());
		expect((await getBookContent("a6"))?.imageAnchors).toBe(own);
		expect(storeBookImages).not.toHaveBeenCalled();
		expect((await getBook("a6"))?.filePath).toBe(STORED_PATH);
	});

	it("refuses a book that has no word index", async () => {
		await addBookWithContent(syncedBook("a7", CONTENT), CONTENT, null, null, null, null);
		raw.exec("DELETE FROM book_content WHERE book_id = 'a7'");
		await expect(
			runUpgradePipeline("a7", {
				payload: payload(),
				trigger: "reimport",
				importerVersion: IMPORTER_VERSION,
				keepOriginal: true,
			}),
		).rejects.toThrow("no word index");
	});

	it("changes nothing when the match is refused", async () => {
		await seed("a8");
		const before = seedReading("a8");
		const result = await runUpgradePipeline("a8", {
			payload: payload({ content: OTHER }),
			trigger: "reimport",
			importerVersion: IMPORTER_VERSION,
			keepOriginal: true,
		});
		expect(result).toEqual({ outcome: "refused", reason: "too-different" });
		expect(wordSnapshot("a8")).toEqual(before);
		expect((await getBookContent("a8"))?.imageAnchors).toBeNull();
		expect((await getBook("a8"))?.filePath).toBeNull();
	});
});

describe("open trigger", () => {
	/** A pre-image EPUB with its original kept: no anchor column, no upgrade yet. */
	async function seedLegacy(id: string) {
		await seed(id, CONTENT, { fileFormat: "epub", filePath: `books/${id}.epub` });
		raw.exec(`UPDATE book_content SET image_anchors = NULL WHERE book_id = '${id}'`);
		return seedReading(id);
	}
	const openBook = async (id: string) => {
		const book = await getBook(id);
		const content = await getBookContent(id);
		if (!book || !content) throw new Error("missing");
		return { book, wants: wantsUpgradeOnOpen(book, content) };
	};

	it("wants an EPUB with its file kept, an older upgrade and something to add", async () => {
		await seedLegacy("o1");
		expect((await openBook("o1")).wants).toBe(true);
		raw.exec("UPDATE book_content SET image_anchors = '[]' WHERE book_id = 'o1'");
		// The styling step still wants the original's markup.
		expect((await openBook("o1")).wants).toBe(true);
		raw.exec("UPDATE book_content SET markup = '{}' WHERE book_id = 'o1'");
		expect((await openBook("o1")).wants).toBe(false);
		raw.exec(
			`UPDATE book_content SET image_anchors = '[{"word":0,"key":"/k","alt":""}]' WHERE book_id = 'o1'`,
		);
		expect((await openBook("o1")).wants).toBe(false);
	});

	it("leaves a book upgraded at this importer version, other formats and books without a file", async () => {
		await seedLegacy("o2");
		raw.exec(
			`UPDATE books SET upgrade_importer_version = ${BOOK_FORMAT_IMPORTER_VERSION} WHERE id = 'o2'`,
		);
		expect((await openBook("o2")).wants).toBe(false);
		await seedLegacy("o3");
		raw.exec("UPDATE books SET file_format = 'txt' WHERE id = 'o3'");
		expect((await openBook("o3")).wants).toBe(false);
		await seedLegacy("o4");
		raw.exec("UPDATE books SET file_path = NULL WHERE id = 'o4'");
		expect((await openBook("o4")).wants).toBe(false);
	});

	it("adds the images of a matching original once, without touching words", async () => {
		const before = await seedLegacy("o5");
		reparsed.payload = payload({ original: null });

		const result = await upgradeOnOpen({ id: "o5", filePath: "books/o5.epub" });

		expect(result).toMatchObject({ outcome: "upgraded", path: "checksum" });
		expect(await anchorsOf("o5")).toHaveLength(1);
		expect(storeBookImages).toHaveBeenCalledWith("o5", [IMAGE], "book_images_upgrade_error");
		expect(wordSnapshot("o5")).toEqual(before);
		const { book, wants } = await openBook("o5");
		// The re-parse ran the book-format importer: a payload without markup would come back the same.
		expect(book.upgradeImporterVersion).toBe(BOOK_FORMAT_IMPORTER_VERSION);
		expect(book.filePath).toBe("books/o5.epub");
		expect(wants).toBe(false);
		expect(upgradeEvents()).toEqual([
			expect.objectContaining({ trigger: "open", path: "checksum" }),
		]);
	});

	it("runs once per importer version: an opened book is not re-parsed again", async () => {
		await seedLegacy("o6");
		reparsed.payload = payload({ original: null, images: [], imageAnchors: [] });
		await upgradeOnOpen({ id: "o6", filePath: "books/o6.epub" });
		expect(await upgradeOnOpen({ id: "o6", filePath: "books/o6.epub" })).toBeNull();
		// Even with the anchors gone again, the marker of the current importer keeps it from another pass.
		raw.exec(
			`UPDATE books SET upgrade_importer_version = ${BOOK_FORMAT_IMPORTER_VERSION} WHERE id = 'o6'`,
		);
		raw.exec("UPDATE book_content SET image_anchors = NULL WHERE book_id = 'o6'");
		expect((await openBook("o6")).wants).toBe(false);
	});

	it("leaves the book as it is when the re-parsed text is too different, and does not retry", async () => {
		const before = await seedLegacy("o7");
		reparsed.payload = payload({ content: OTHER, original: null });

		const result = await upgradeOnOpen({ id: "o7", filePath: "books/o7.epub" });

		expect(result).toEqual({ outcome: "refused", reason: "too-different" });
		expect((await getBookContent("o7"))?.imageAnchors).toBeNull();
		expect(storeBookImages).not.toHaveBeenCalled();
		expect(wordSnapshot("o7")).toEqual(before);
		expect((await getBook("o7"))?.upgradeImporterVersion).toBe(BOOK_FORMAT_IMPORTER_VERSION);
		expect((await openBook("o7")).wants).toBe(false);
	});

	it("writes nothing when the reader closed before the re-parse finished, and tries again later", async () => {
		await seedLegacy("o8");
		reparsed.payload = payload({ original: null });
		const controller = new AbortController();
		controller.abort();
		expect(
			await upgradeOnOpen({ id: "o8", filePath: "books/o8.epub" }, controller.signal),
		).toBeNull();
		expect((await getBookContent("o8"))?.imageAnchors).toBeNull();
		expect((await openBook("o8")).wants).toBe(true);
		expect(await upgradeOnOpen({ id: "o8", filePath: "books/o8.epub" })).toMatchObject({
			outcome: "upgraded",
		});
	});

	it("keeps wanting the upgrade while a run is in flight, so the reader effect does not cancel it", async () => {
		await seedLegacy("o10");
		reparsed.payload = payload({ original: null });
		const running = upgradeOnOpen({ id: "o10", filePath: "books/o10.epub" });
		expect((await openBook("o10")).wants).toBe(true);
		expect(await running).toMatchObject({ outcome: "upgraded" });
		expect((await getBook("o10"))?.upgradeImporterVersion).toBe(BOOK_FORMAT_IMPORTER_VERSION);
	});

	it("reports a file that cannot be parsed and does not parse it again, in this session or the next", async () => {
		await seedLegacy("o9");
		const { runImportPipeline } = await import("@lesefluss/book-import");
		vi.mocked(runImportPipeline).mockRejectedValueOnce(new Error("bad zip"));
		expect(await upgradeOnOpen({ id: "o9", filePath: "books/o9.epub" })).toBeNull();
		expect(reportEvent).toHaveBeenCalledWith("book_upgrade_error", {
			message: "Error: bad zip",
			extra: { trigger: "open" },
		});
		vi.mocked(runImportPipeline).mockClear();
		expect(await upgradeOnOpen({ id: "o9", filePath: "books/o9.epub" })).toBeNull();
		expect(runImportPipeline).not.toHaveBeenCalled();
		expect((await getBook("o9"))?.upgradeImporterVersion).toBe(BOOK_FORMAT_IMPORTER_VERSION);
		expect((await openBook("o9")).wants).toBe(false);
	});

	it("tries a file that could not be read, timed out or failed to style, again in a later session", async () => {
		const { readOriginalFile } = await import("../../book-import/sources/read-file");
		const { runImportPipeline } = await import("@lesefluss/book-import");
		vi.mocked(readOriginalFile).mockRejectedValueOnce(new Error("FILE_READ_FAILED"));
		vi.mocked(runImportPipeline).mockClear();
		vi.mocked(runImportPipeline)
			.mockRejectedValueOnce(new Error("IMPORT_TIMEOUT"))
			.mockRejectedValueOnce(new Error("EPUB_STYLE_FAILED"));
		for (const id of ["o11", "o12", "o13"]) {
			await seedLegacy(id);
			expect(await upgradeOnOpen({ id, filePath: `books/${id}.epub` })).toBeNull();
			expect((await getBook(id))?.upgradeImporterVersion ?? 0).toBeLessThan(
				BOOK_FORMAT_IMPORTER_VERSION,
			);
			expect((await openBook(id)).wants).toBe(true);
		}
		expect(runImportPipeline).toHaveBeenCalledTimes(2);
	});
});

describe("catalog trigger", () => {
	const download = () => Promise.resolve(new Blob([new Uint8Array(3)]));

	it("keeps the downloaded original and adds its images without touching words", async () => {
		await seed("c1", CONTENT, { source: "gutenberg", catalogId: "gutenberg:84" });
		const before = seedReading("c1");
		reparsed.payload = payload({ content: NEAR });

		const result = await upgradeFromCatalog(await bookOf("c1"), download);

		expect(result).toMatchObject({ outcome: "upgraded", path: "alignment", fileCopyFailed: false });
		expect(await anchorsOf("c1")).toHaveLength(1);
		expect((await getBook("c1"))?.filePath).toBe(STORED_PATH);
		expect(wordSnapshot("c1")).toEqual(before);
		expect(upgradeEvents()).toEqual([
			expect.objectContaining({ trigger: "catalog", outcome: "upgraded", path: "alignment" }),
		]);
	});

	it("leaves a book that already has its original, and a refused download changes nothing", async () => {
		await seed("c2", CONTENT, { filePath: "books/c2.epub" });
		const fetch = vi.fn(download);
		expect(await upgradeFromCatalog(await bookOf("c2"), fetch)).toBeNull();
		expect(fetch).not.toHaveBeenCalled();

		await seed("c3");
		const before = seedReading("c3");
		reparsed.payload = payload({ content: OTHER });
		expect(await upgradeFromCatalog(await bookOf("c3"), download)).toEqual({
			outcome: "refused",
			reason: "too-different",
		});
		expect(wordSnapshot("c3")).toEqual(before);
		expect((await getBook("c3"))?.filePath).toBeNull();
	});
});
