// @vitest-environment node
/**
 * The full backup against a real SQLite library holding a row in every table,
 * read back with an independent zip reader.
 */
import { createHash } from "node:crypto";
import {
	SYNCED_SETTING_KEYS,
	SyncBookmarkSchema,
	SyncBookSchema,
	SyncPageMarkSchema,
	SyncReadingSessionSchema,
} from "@lesefluss/core";
import JSZip from "jszip";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb } from "../../db/__tests__/test-db";

const { db, raw, close } = createTestDb();
vi.mock("../../db/index", () => ({
	get db() {
		return db;
	},
}));
// sync/index registers an e2e hook on `window` at import; the mappers are all this test needs.
vi.mock("../../../test-hooks/sync", () => ({ exposeRemoteSettingsApply: () => {} }));
afterAll(close);

const { addBookImages, addBookWithContent } = await import("../../db/queries/books");
const { writeBackup } = await import("../write-backup");
const { BackupArchive, inThreadChannel } = await import("../archive-client");

/** The same archive path the job takes, held in memory: node has no OPFS. */
function memoryArchive(signal?: AbortSignal) {
	const out: { file?: Blob } = {};
	const archive = new BackupArchive(
		inThreadChannel(),
		{
			format: "file",
			append: async () => {},
			close: async (file) => {
				out.file = file;
			},
		},
		signal,
	);
	return { archive, out };
}

const CONTENT = "# One\n\nFirst paragraph here.\n\nSecond paragraph here.";
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
const ORIGINAL = Buffer.from("PK epub bytes");
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

function sourceOf(bytes: Uint8Array) {
	return {
		size: bytes.length,
		read: async (offset: number, length: number) => bytes.slice(offset, offset + length),
	};
}

function book(id: string, over: Record<string, unknown> = {}) {
	return {
		id,
		title: `Book ${id}`,
		fileFormat: "epub",
		size: Buffer.byteLength(CONTENT),
		isActive: false,
		addedAt: 1,
		updatedAt: 1,
		metadataUpdatedAt: 1,
		...over,
	};
}

async function seed() {
	await addBookWithContent(
		book("b1b1b1b1", {
			filePath: "books/b1b1b1b1.epub",
			wordPosition: 4,
			originKey: "gutenberg:84",
			chapterError: "toc unreadable",
		}),
		CONTENT,
		null,
		[{ title: "One", startByte: 0 }],
		null,
		[{ key: "/i/map.png", alt: "map", startByte: 0 }],
	);
	await addBookImages("b1b1b1b1", [
		{
			key: "/i/map.png",
			mime: "image/png",
			dataUrl: `data:image/png;base64,${PNG.toString("base64")}`,
			width: 2,
			height: 3,
			isLineArt: true,
		},
	]);
	await addBookWithContent(
		book("b2b2b2b2", { fileFormat: "txt" }),
		CONTENT,
		null,
		null,
		null,
		null,
	);
	await addBookWithContent(book("deaddead", { deleted: true }), CONTENT, null, null, null, null);
	raw.exec(`
		INSERT INTO settings (id, ambience_mix, updated_at) VALUES (1, '{"master":0.5,"layers":{"rain":0.6}}', 1);
		INSERT INTO series (id, title, source_url, toc_url, provider, created_at, updated_at) VALUES
			('s1', 'Serial', 'https://x', 'https://x/toc', 'rss', 1, 1),
			('s0', 'Dropped', 'https://y', 'https://y/toc', 'rss', 1, 1);
		UPDATE series SET deleted = 1 WHERE id = 's0';
		INSERT INTO highlights (id, book_id, start_word, end_word, note, created_at, updated_at)
			VALUES ('h1', 'b1b1b1b1', 1, 2, 'a note', 1, 1);
		INSERT INTO glossary_entries (id, book_id, label, color, created_at, updated_at)
			VALUES ('g1', 'b1b1b1b1', 'Gregor', 'blue', 1, 1);
		INSERT INTO reading_sessions (id, book_id, mode, started_at, ended_at, duration_ms, words_read, updated_at)
			VALUES ('r1', 'b1b1b1b1', 'scroll', 1, 2, 60000, 200, 2);
		INSERT INTO reading_goals (id, book_id, mode, started_at, start_word, plan_start_date, plan_start_word, target_date, daily_percent, created_at, updated_at)
			VALUES ('goal1', 'b1b1b1b1', 'deadline', 1, 0, '2026-11-01', 0, '2026-12-01', 5, 1, 1);
		INSERT INTO bookmarks (id, book_id, word, created_at, updated_at) VALUES ('bm1', 'b1b1b1b1', 3, 1, 1);
		INSERT INTO bookmarks (id, book_id, word, deleted, created_at, updated_at) VALUES ('bm0', 'b1b1b1b1', 4, 1, 1, 1);
		INSERT INTO wishlist (id, kind, ref, title, created_at, updated_at) VALUES ('w1', 'catalog', 'gutenberg:1', 'Wish', 1, 1);
		INSERT INTO speed_tests (id, reading_wpm, passage_id, created_at, updated_at) VALUES ('t1', 250, 'p1', 1, 1);
		INSERT INTO custom_themes (id, name, mode, background, foreground, surface, accent, deleted, created_at, updated_at) VALUES ('custom:00000000-0000-4000-8000-000000000001', 'Dusk', 'dark', '#101820', '#e0e0e0', '#1a2430', '#ff9900', 0, 1, 1);
		INSERT INTO custom_themes (id, name, mode, background, foreground, surface, accent, deleted, created_at, updated_at) VALUES ('custom:00000000-0000-4000-8000-000000000002', 'Gone', 'light', '#ffffff', '#111111', '#eeeeee', '#336699', 1, 1, 2);
		INSERT INTO saved_mixes (id, name, mix, deleted, created_at, updated_at) VALUES ('00000000-0000-4000-8000-000000000001', 'Night', '{"master":0.5,"layers":{"rain":0.5}}', 0, 1, 1);
		INSERT INTO saved_mixes (id, name, mix, deleted, created_at, updated_at) VALUES ('00000000-0000-4000-8000-000000000002', 'Gone', '{"master":0.5,"layers":{}}', 1, 1, 2);
		INSERT INTO collections (id, name, sort_order, created_at, updated_at) VALUES ('c1', 'Shelf', 0, 1, 1);
		INSERT INTO collections (id, name, sort_order, source_connector_id, source_path, watched, created_at, updated_at) VALUES ('c2', 'Comics', 1, 'c0ffee01', 'comics/', 1, 1, 1);
		INSERT INTO connectors (id, kind, label, display_host, plain_http, created_at, updated_at) VALUES ('c0ffee01', 's3', 'My bucket', 's3.example.com', 0, 1, 1);
		INSERT INTO connectors (id, kind, label, display_host, plain_http, deleted, created_at, updated_at) VALUES ('c0ffee02', 'opds', 'Gone', 'komga.example', 0, 1, 1, 1);
		INSERT INTO collection_books (collection_id, book_id, updated_at) VALUES ('c1', 'b1b1b1b1', 1);
		INSERT INTO collection_entries (id, collection_id, title, series_index, created_at, updated_at) VALUES ('e000000000000001', 'c1', 'Missing', 2, 1, 1);
		INSERT INTO collection_entries (id, collection_id, title, linked_book_id, deleted, created_at, updated_at) VALUES ('e000000000000002', 'c1', 'Linked', 'b1b1b1b1', 1, 1, 1);
		INSERT INTO smart_shelves (id, name, conditions, sort_order, created_at, updated_at) VALUES ('ss1', 'Smart', '[]', 0, 1, 1);
		INSERT INTO page_marks (id, book_id, page, kind, color, width, geom, text, deleted, created_at, updated_at) VALUES
			('aaaaaaaaaaaaaaa1', 'b1b1b1b1', 3, 'pen', 'yellow', 'medium', '{"pts":[1,2,3,4]}', NULL, 0, 1, 2),
			('aaaaaaaaaaaaaaa2', 'b1b1b1b1', 3, 'text', 'blue', 'thin', '{"x":5,"y":6,"w":3500}', 'see p. 4', 0, 1, 1),
			('aaaaaaaaaaaaaaa3', 'b1b1b1b1', 4, 'rect', 'pink', 'thick', '{"x1":1,"y1":2,"x2":3,"y2":4}', NULL, 1, 1, 1),
			('aaaaaaaaaaaaaaa4', 'b1b1b1b1', 4, 'pen', 'pink', 'thick', 'not json', NULL, 0, 1, 1);
	`);
}

let read: JSZip;
let manifest: Awaited<ReturnType<typeof writeBackup>>;
const progress: { book: number; books: number }[] = [];
const originalsRead: string[] = [];

beforeAll(async () => {
	await seed();
	const { archive, out } = memoryArchive();
	await archive.open("b.zip", new Date());
	manifest = await writeBackup(archive, {
		appVersion: "9.9.9",
		now: new Date(Date.UTC(2026, 10, 19)),
		onProgress: ({ book, books, fileShare }) => {
			if (fileShare === undefined) progress.push({ book, books });
		},
		openOriginal: async (path) => {
			originalsRead.push(path);
			return sourceOf(ORIGINAL);
		},
	});
	await archive.finish();
	read = await JSZip.loadAsync(await (out.file as Blob).arrayBuffer(), { checkCRC32: true });
});

const data = async <T = Record<string, unknown>[]>(name: string): Promise<T> =>
	JSON.parse((await read.file(`data/${name}.json`)?.async("string")) ?? "null");

describe("writeBackup", () => {
	it("holds every live book in its sync shape, plus what only the device knows", async () => {
		const books = await data("books");
		expect(books.map((b) => b.bookId).sort()).toEqual(["b1b1b1b1", "b2b2b2b2"]);
		const b1b1b1b1 = books.find((b) => b.bookId === "b1b1b1b1");
		expect(SyncBookSchema.safeParse(b1b1b1b1).error?.issues).toBeUndefined();
		expect(b1b1b1b1).toMatchObject({
			wordPosition: 4,
			tokenizerVersion: expect.any(Number),
			fileFormat: "epub",
			originKey: "gutenberg:84",
			chapterError: "toc unreadable",
			imageCount: 1,
			original: { sha256: sha(ORIGINAL) },
		});
		expect(b1b1b1b1).not.toHaveProperty("content");
	});

	it("holds every annotation, progress, stat and setting table, tombstones left out", async () => {
		expect((await data("series")).map((r) => r.seriesId)).toEqual(["s1"]);
		expect(await data("highlights")).toMatchObject([{ highlightId: "h1", note: "a note" }]);
		expect(await data("glossary")).toMatchObject([{ entryId: "g1", label: "Gregor" }]);
		expect(await data("readingSessions")).toMatchObject([{ sessionId: "r1", wordsRead: 200 }]);
		expect(await data("readingGoals")).toMatchObject([{ goalId: "goal1" }]);
		expect((await data("bookmarks")).map((r) => r.bookmarkId)).toEqual(["bm1"]);
		expect(await data("wishlist")).toHaveLength(1);
		expect(await data("speedTests")).toHaveLength(1);
		expect(await data("customThemes")).toMatchObject([
			{ themeId: "custom:00000000-0000-4000-8000-000000000001", name: "Dusk" },
		]);
		expect(await data("savedMixes")).toMatchObject([{ name: "Night" }]);
		expect(await data("collections")).toHaveLength(2);
		expect(await data("collectionBooks")).toHaveLength(1);
		expect(await data("collectionEntries")).toMatchObject([
			{ entryId: "e000000000000001", title: "Missing", seriesIndex: 2 },
		]);
		expect(await data("smartShelves")).toHaveLength(1);
		const settings = await data<Record<string, Record<string, unknown>>>("settings");
		expect(Object.keys(settings.synced).sort()).toEqual(
			[...SYNCED_SETTING_KEYS, "updatedAt"].sort(),
		);
		expect(settings.localOnly).toHaveProperty("ambienceOn");
		expect(settings.localOnly).toHaveProperty("onboardingCompleted");
		expect(settings.localOnly).toHaveProperty("devMode");
		expect(settings.localOnly).not.toHaveProperty("wpm");
		expect(settings.localOnly).not.toHaveProperty("id");
		expect(read.file("data/devices.json")).toBeNull();
	});

	it("holds the live page marks in their sync shape, tombstones and unreadable rows left out (LESE-297.3)", async () => {
		const marks = await data("pageMarks");
		expect(marks.map((m) => SyncPageMarkSchema.safeParse(m).success)).toEqual([true, true]);
		expect(marks).toEqual([
			expect.objectContaining({
				markId: "aaaaaaaaaaaaaaa1",
				bookId: "b1b1b1b1",
				page: 3,
				kind: "pen",
				geom: { pts: [1, 2, 3, 4] },
				updatedAt: 2,
			}),
			expect.objectContaining({ markId: "aaaaaaaaaaaaaaa2", kind: "text", text: "see p. 4" }),
		]);
		expect(manifest.counts.pageMarks).toBe(2);
		expect(manifest.version).toBe(3);
	});

	it("keeps the original file exactly as imported, marks or not (LESE-297.3)", async () => {
		expect(
			Buffer.from((await read.file(`originals/${sha(ORIGINAL)}.epub`)?.async("uint8array")) ?? []),
		).toEqual(ORIGINAL);
	});

	it("keeps a collection's watched folder as its connection id and path only (LESE-270.6)", async () => {
		const comics = (await data("collections")).find((c) => c.collectionId === "c2");
		expect(comics).toMatchObject({
			sourceConnectorId: "c0ffee01",
			sourcePath: "comics/",
			watched: true,
		});
		expect(
			Object.keys(comics ?? {}).filter((key) =>
				/secret|accessKey|password|endpoint|url/i.test(key),
			),
		).toEqual([]);
	});

	it("keeps the folder's connection as its label and host, never a key, so a restore can set it up again", async () => {
		const connectors = await data("connectors");
		expect(connectors).toEqual([
			expect.objectContaining({
				connectorId: "c0ffee01",
				label: "My bucket",
				displayHost: "s3.example.com",
			}),
		]);
		expect(
			Object.keys(connectors[0] ?? {}).filter((key) =>
				/secret|accessKey|password|endpoint|url|bucket/i.test(key),
			),
		).toEqual([]);
	});

	it("writes each book's content verbatim, its images and its original by hash", async () => {
		const content = JSON.parse(
			(await read.file("books/b1b1b1b1/content.json")?.async("string")) ?? "{}",
		);
		expect(content.content).toBe(CONTENT);
		expect(content.chapters).toBe('[{"title":"One","startWord":0}]');
		expect(JSON.parse(content.wordIndex)).toBeTruthy();
		expect(JSON.parse(content.imageAnchors)).toEqual([{ word: 0, key: "/i/map.png", alt: "map" }]);
		expect(content.images).toEqual([
			{
				key: "/i/map.png",
				sha256: sha(PNG),
				mime: "image/png",
				width: 2,
				height: 3,
				isLineArt: true,
			},
		]);
		expect(
			Buffer.from((await read.file(`blobs/${sha(PNG)}.png`)?.async("uint8array")) ?? []),
		).toEqual(PNG);
		expect(
			Buffer.from((await read.file(`originals/${sha(ORIGINAL)}.epub`)?.async("uint8array")) ?? []),
		).toEqual(ORIGINAL);
		expect(read.file(/^books\/b1b1b1b1\/(images|original)/)).toEqual([]);
		expect(originalsRead).toEqual(["books/b1b1b1b1.epub"]);
		expect(read.file("books/b2b2b2b2/content.json")).not.toBeNull();
		expect(read.file("books/deaddead/content.json")).toBeNull();
	});

	it("reports book by book and closes with a manifest that counts what it wrote", async () => {
		expect(progress).toEqual([
			{ book: 0, books: 2 },
			{ book: 1, books: 2 },
			{ book: 2, books: 2 },
		]);
		const written = JSON.parse((await read.file("manifest.json")?.async("string")) ?? "{}");
		expect(written).toEqual(manifest);
		expect(manifest).toMatchObject({
			format: "lesefluss-backup",
			version: 3,
			appVersion: "9.9.9",
			blobs: [sha(PNG)],
			exportedAt: Date.UTC(2026, 10, 19),
			counts: { books: 2, highlights: 1, bookContents: 2, images: 1, originals: 1, bookmarks: 1 },
		});
		expect(manifest.schemaTag).toMatch(/^\d{4}_/);
	});

	it("names a page book's position, bookmarks and sessions Page N of M beside the positions a restore reads (LESE-262.8 ac-4)", async () => {
		await addBookWithContent(
			book("facefeed", {
				fileFormat: "cbz",
				positionUnit: "page",
				wordCount: 20_000,
				wordPosition: 11_500,
			}),
			"",
			null,
			null,
			null,
			null,
		);
		raw.exec(`
			INSERT INTO bookmarks (id, book_id, word, created_at, updated_at) VALUES ('bmp', 'facefeed', 19999, 1, 1);
			INSERT INTO reading_sessions (id, book_id, mode, started_at, ended_at, duration_ms, words_read, start_word, end_word, furthest_word, updated_at)
				VALUES ('rp', 'facefeed', 'page', 1, 2, 60000, 0, 0, 3000, 3200, 2);
		`);
		try {
			const { archive, out } = memoryArchive();
			await archive.open("p.zip", new Date());
			await writeBackup(archive, { appVersion: "x", now: new Date() });
			await archive.finish();
			const zip = await JSZip.loadAsync(await (out.file as Blob).arrayBuffer());
			const rows = async (name: string): Promise<Record<string, unknown>[]> =>
				JSON.parse((await zip.file(`data/${name}.json`)?.async("string")) ?? "[]");
			const books = await rows("books");
			expect(books.find((b) => b.bookId === "facefeed")).toMatchObject({
				wordPosition: 11_500,
				page: "Page 12 of 20",
			});
			expect(books.find((b) => b.bookId === "b1b1b1b1")).not.toHaveProperty("page");
			const bookmark = (await rows("bookmarks")).find((b) => b.bookmarkId === "bmp");
			expect(bookmark).toMatchObject({ word: 19_999, page: "Page 20 of 20" });
			expect(SyncBookmarkSchema.safeParse(bookmark).success).toBe(true);
			const sessions = await rows("readingSessions");
			const session = sessions.find((r) => r.sessionId === "rp");
			expect(session).toMatchObject({
				startPage: "Page 1 of 20",
				endPage: "Page 4 of 20",
				furthestPage: "Page 4 of 20",
			});
			expect(SyncReadingSessionSchema.safeParse(session).success).toBe(true);
			expect(sessions.find((r) => r.sessionId === "r1")).not.toHaveProperty("startPage");
		} finally {
			raw.exec(`
				DELETE FROM bookmarks WHERE id = 'bmp';
				DELETE FROM reading_sessions WHERE id = 'rp';
				DELETE FROM book_content WHERE book_id = 'facefeed';
				DELETE FROM books WHERE id = 'facefeed';
			`);
		}
	});

	it("leaves out a file whose bytes differ from its hash, and every book sharing that hash, in one entry", async () => {
		const claimed = "a".repeat(64);
		raw.exec(
			`UPDATE books SET file_path = 'books/' || id || '.epub', file_format = 'epub', original_sha256 = '${claimed}' WHERE id IN ('b1b1b1b1', 'b2b2b2b2')`,
		);
		try {
			const { archive, out } = memoryArchive();
			await archive.open("b.zip", new Date());
			const changed = await writeBackup(archive, {
				appVersion: "x",
				now: new Date(),
				openOriginal: async () => sourceOf(ORIGINAL),
			});
			await archive.finish();
			const zip = await JSZip.loadAsync(await (out.file as Blob).arrayBuffer());
			expect(changed.counts.originals).toBe(0);
			expect(changed.leftOut?.map((b) => b.bookId)).toEqual(["b1b1b1b1", "b2b2b2b2"]);
			expect(Object.keys(zip.files).filter((name) => name.startsWith("originals/"))).toEqual([
				`originals/${claimed}.epub`,
			]);
			const books = JSON.parse((await zip.file("data/books.json")?.async("string")) ?? "[]");
			expect(books.map((b: { original: unknown }) => b.original)).toEqual([null, null]);
		} finally {
			raw.exec(
				`UPDATE books SET file_path = NULL, file_format = 'txt', original_sha256 = NULL WHERE id = 'b2b2b2b2'`,
			);
			raw.exec(
				`UPDATE books SET file_path = 'books/b1b1b1b1.epub', original_sha256 = NULL WHERE id = 'b1b1b1b1'`,
			);
		}
	});

	it("says a streamed page book's file stays in your storage (LESE-372)", async () => {
		await addBookWithContent(
			book("5ca1ab1e", { fileFormat: "cbz", positionUnit: "page", sourceConnectorId: "c0ffee01" }),
			"",
			null,
			null,
			null,
			null,
		);
		try {
			const { archive } = memoryArchive();
			await archive.open("s.zip", new Date());
			const manifest = await writeBackup(archive, { appVersion: "x", now: new Date() });
			await archive.finish();
			expect(manifest.leftOut).toContainEqual({
				bookId: "5ca1ab1e",
				title: "Book 5ca1ab1e",
				reason: "streamed",
			});
		} finally {
			raw.exec(
				`DELETE FROM book_content WHERE book_id = '5ca1ab1e'; DELETE FROM books WHERE id = '5ca1ab1e';`,
			);
		}
	});

	it("leaves out a file that comes up short partway", async () => {
		const { archive } = memoryArchive();
		await archive.open("b.zip", new Date());
		const short = await writeBackup(archive, {
			appVersion: "x",
			now: new Date(),
			openOriginal: async () => ({ ...sourceOf(ORIGINAL), size: ORIGINAL.length + 10 }),
		});
		await archive.finish();
		expect(short.counts.originals).toBe(0);
		expect(short.leftOut).toEqual([
			{ bookId: "b1b1b1b1", title: "Book b1b1b1b1", reason: "unreadable" },
		]);
	});

	it("leaves out and names a file larger than a restore takes, without reading it", async () => {
		const { archive } = memoryArchive();
		await archive.open("b.zip", new Date());
		const tooBig = await writeBackup(archive, {
			appVersion: "x",
			now: new Date(),
			openOriginal: async () => ({
				size: 100 * 1024 * 1024 + 1,
				read: async () => {
					throw new Error("read a file over its cap");
				},
			}),
		});
		await archive.finish();
		expect(tooBig.counts.originals).toBe(0);
		expect(tooBig.leftOut).toEqual([
			{ bookId: "b1b1b1b1", title: "Book b1b1b1b1", reason: "too_large" },
		]);
	});

	it("leaves out and names a file that would make the backup too large to restore", async () => {
		const { archive } = memoryArchive();
		await archive.open("b.zip", new Date());
		Object.defineProperty(archive, "bytesWritten", { get: () => 1000 * 1024 * 1024 });
		const full = await writeBackup(archive, {
			appVersion: "x",
			now: new Date(),
			openOriginal: async () => sourceOf(ORIGINAL),
		});
		await archive.finish();
		expect(full.counts.originals).toBe(0);
		expect(full.leftOut).toEqual([
			{ bookId: "b1b1b1b1", title: "Book b1b1b1b1", reason: "too_large" },
		]);
	});

	it("leaves out a book deleted while the backup ran, text and row alike", async () => {
		const { archive, out } = memoryArchive();
		await archive.open("b.zip", new Date());
		const midway = await writeBackup(archive, {
			appVersion: "x",
			now: new Date(),
			// The books are listed before the first report; the text is read after it.
			onProgress: ({ book }) => {
				if (book === 0) raw.exec("DELETE FROM book_content WHERE book_id = 'b2b2b2b2'");
			},
		});
		await archive.finish();
		const zip = await JSZip.loadAsync(await (out.file as Blob).arrayBuffer());
		const books = JSON.parse((await zip.file("data/books.json")?.async("string")) ?? "[]");
		expect(books.map((b: { bookId: string }) => b.bookId)).toEqual(["b1b1b1b1"]);
		expect(zip.file("books/b2b2b2b2/content.json")).toBeNull();
		expect(midway.counts).toMatchObject({ books: 1, bookContents: 1 });
	});

	it("stops at the next file once cancelled, inside a book too", async () => {
		const controller = new AbortController();
		const { archive } = memoryArchive(controller.signal);
		await archive.open("b.zip", new Date());
		const seen: number[] = [];
		const run = writeBackup(archive, {
			appVersion: "x",
			now: new Date(),
			signal: controller.signal,
			onProgress: ({ book }) => seen.push(book),
			openOriginal: async () => {
				controller.abort();
				return sourceOf(new Uint8Array(4));
			},
		});
		await expect(run).rejects.toThrow();
		expect(archive.bytesWritten).toBeGreaterThan(0);
		// Aborted while reading the first book's original: that book never completes.
		expect(seen).toEqual([0]);
	});
});
