// @vitest-environment node
/**
 * Backup format 2 (markup, `blobs/`, `originals/`) written from one real
 * library and restored into fresh ones, with and without a blob store, and a
 * format 1 backup restored as before.
 */
import { createHash } from "node:crypto";
import { Capacitor } from "@capacitor/core";
import { type BookMarkup, parseBookMarkup, serializeBookMarkup, wordPos } from "@lesefluss/core";
import JSZip from "jszip";
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { BlobBackend } from "../../blobs";
import { createTestDb } from "../../db/__tests__/test-db";

const source = createTestDb();
let current = source;
vi.mock("../../db/index", () => ({
	get db() {
		return current.db;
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
vi.mock("../../sync/index", async (importOriginal) => ({
	...(await importOriginal<object>()),
	fetchAccountTombstones: async () => null,
}));
const saveOriginalFile = vi.hoisted(() =>
	vi.fn(async (id: string, _original: { bytes: ArrayBuffer; extension: string }) => `books/${id}`),
);
const saveClaimedOriginal = vi.hoisted(() =>
	vi.fn(
		async (
			id: string,
			original: {
				sha256: string;
				extension: string;
				chunks: () => AsyncIterable<Uint8Array>;
			},
			_fileFormat?: string,
		): Promise<string | null> => {
			const bytes: number[] = [];
			for await (const chunk of original.chunks()) bytes.push(...chunk);
			claimedBytes.push(bytes);
			return `books/${id}`;
		},
	),
);
const claimedBytes = vi.hoisted((): number[][] => []);
vi.mock("../../book-import/commit", () => ({ saveOriginalFile, saveClaimedOriginal }));
vi.mock("@capawesome/capacitor-file-picker", () => ({ FilePicker: { pickFiles: vi.fn() } }));

const stored = vi.hoisted(() => new Map<string, ArrayBuffer>());
const store = vi.hoisted(() => ({ on: true }));
vi.mock("../../blobs", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../blobs")>();
	return { ...actual, blobBackend: () => (store.on ? memory : null) };
});
const memory: BlobBackend = {
	has: async (name) => stored.has(name),
	write: async (name, bytes) => {
		stored.set(name, bytes);
	},
	read: async (name) => {
		const bytes = stored.get(name);
		if (!bytes) throw new Error(`${name} missing`);
		return bytes;
	},
	remove: async (name) => {
		stored.delete(name);
	},
	list: async () => [...stored.keys()].map((name) => ({ name, modifiedAt: 0 })),
};

const { addBookImages, addBookWithContent, getBookContent, getBookImageData, getBookImages } =
	await import("../../db/queries/books");
const { queries } = await import("../../db/queries");
const { bookImageDataUrl, storeBookBlobs } = await import("../../blobs");
const { writeBackup } = await import("../write-backup");
const { BackupArchive, inThreadChannel } = await import("../archive-client");
const { openBackupFile, runRestore, getRestoreJob, resetRestore } = await import("../restore");

const CONTENT = "# One\n\nFirst paragraph here.\n\nSecond paragraph here.";
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
const ORIGINAL = Buffer.from("PK epub bytes");
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const dataUrl = `data:image/png;base64,${PNG.toString("base64")}`;
const at = (part: string) => CONTENT.indexOf(part);

const MARKUP = parseBookMarkup(
	serializeBookMarkup({
		formatVersion: 1,
		blocks: [],
		marks: [{ type: "em", start: at("First"), end: at("First") + 5 }],
		headings: [],
		chapters: [],
		imageAnchors: [{ at: at("Second"), image: sha(PNG), alt: "map" }],
		pageBreaks: [],
	} as unknown as BookMarkup),
	CONTENT,
) as BookMarkup;

const opened: ReturnType<typeof createTestDb>[] = [source];
afterAll(() => {
	for (const db of opened) db.close();
});

function book(id: string, over: Record<string, unknown> = {}) {
	return {
		id,
		title: `Book ${id}`,
		fileFormat: "epub",
		size: Buffer.byteLength(CONTENT),
		isActive: false,
		addedAt: 1,
		updatedAt: 100,
		metadataUpdatedAt: 1,
		filePath: `books/${id}.epub`,
		...over,
	};
}

const pngBlob = () => ({
	sha256: sha(PNG),
	mime: "image/png",
	width: 2,
	height: 3,
	isLineArt: true,
	bytes: PNG.buffer.slice(PNG.byteOffset, PNG.byteOffset + PNG.length) as ArrayBuffer,
});

/** a1: book format with a blob figure; a2: shares a1's picture; a3: a legacy book with a `book_images` row. */
async function seedSource() {
	const anchor = [{ key: sha(PNG), alt: "map", startByte: at("Second") }];
	await addBookWithContent(
		book("a1a1a1a1", { wordPosition: wordPos(4) }),
		CONTENT,
		null,
		null,
		null,
		anchor,
		serializeBookMarkup(MARKUP),
	);
	await storeBookBlobs("a1a1a1a1", [pngBlob()], memory);
	await addBookWithContent(book("a2a2a2a2"), CONTENT, null, null, null, anchor);
	await storeBookBlobs("a2a2a2a2", [pngBlob()], memory);
	await addBookWithContent(book("a3a3a3a3", { filePath: null }), CONTENT, null, null, null, [
		{ key: "/i/map.png", alt: "map", startByte: at("Second") },
	]);
	await addBookImages("a3a3a3a3", [
		{ key: "/i/map.png", mime: "image/png", dataUrl, width: 2, height: 3, isLineArt: true },
	]);
	source.raw.exec(`
		INSERT INTO collections (id, name, sort_order, ordered, created_at, updated_at) VALUES ('c1', 'Shelf', 0, 1, 1, 1);
		INSERT INTO collection_books (collection_id, book_id, series_index, updated_at) VALUES ('c1', 'a1a1a1a1', 1, 1);
		INSERT INTO collection_entries (id, collection_id, title, author, series_index, source_sha256, created_at, updated_at)
			VALUES ('e000000000000001', 'c1', 'Missing', 'Someone', 2, '${"f".repeat(64)}', 1, 1);
	`);
}

async function exportBackup(): Promise<File> {
	const out: { file?: Blob } = {};
	const archive = new BackupArchive(inThreadChannel(), {
		format: "file",
		append: async () => {},
		close: async (file) => {
			out.file = file;
		},
	});
	await archive.open("b.zip", new Date());
	await writeBackup(archive, {
		appVersion: "9.9.9",
		now: new Date(Date.UTC(2026, 10, 21)),
		openOriginal: async () => ({
			size: ORIGINAL.length,
			read: async (offset: number, length: number) =>
				new Uint8Array(ORIGINAL.subarray(offset, offset + length)),
		}),
	});
	await archive.finish();
	if (!out.file) throw new Error("archive wrote no file");
	return new File([out.file], "b.zip");
}

const zipFile = async (zip: JSZip) =>
	new File([(await zip.generateAsync({ type: "uint8array" })) as BlobPart], "t.zip");

/** The backup as format 1 laid it out: pictures and the original in each book's folder. */
async function asFormat1(file: File): Promise<File> {
	const zip = await JSZip.loadAsync(await file.arrayBuffer());
	const json = async (name: string) =>
		JSON.parse((await zip.file(name)?.async("string")) ?? "null");
	const manifest = await json("manifest.json");
	zip.file("manifest.json", JSON.stringify({ ...manifest, version: 1, blobs: undefined }));
	const books = await json("data/books.json");
	for (const row of books) {
		const dir = `books/${row.bookId}`;
		const record = await json(`${dir}/content.json`);
		record.images = await Promise.all(
			record.images.map(async (image: { sha256: string }, i: number) => {
				const bytes = await zip.file(`blobs/${image.sha256}.png`)?.async("uint8array");
				zip.file(`${dir}/images/${i}.png`, bytes ?? new Uint8Array());
				const { sha256: _sha, ...rest } = image;
				return { bookId: row.bookId, ...rest, file: `images/${i}.png` };
			}),
		);
		zip.file(`${dir}/content.json`, JSON.stringify(record));
		zip.remove(`${dir}/markup.json`);
		if (row.original) {
			const bytes = await zip
				.file(`originals/${row.original.sha256}.${row.fileFormat}`)
				?.async("uint8array");
			zip.file(`${dir}/original.${row.fileFormat}`, bytes ?? new Uint8Array());
		}
		delete row.original;
		delete row.imageCount;
	}
	zip.file("data/books.json", JSON.stringify(books));
	zip.remove("blobs");
	zip.remove("originals");
	return zipFile(zip);
}

function useLibrary(blobStore: boolean) {
	const library = createTestDb();
	opened.push(library);
	current = library;
	store.on = blobStore;
	stored.clear();
	return library;
}

async function restore(file: File) {
	resetRestore();
	await openBackupFile(file);
	await runRestore();
	const done = getRestoreJob();
	if (done.status !== "done") throw new Error(`restore ended ${JSON.stringify(done)}`);
	return done.summary;
}

const anchorKeys = async (id: string) =>
	queries.parseImageAnchors((await getBookContent(id))?.imageAnchors ?? null).map((a) => a.key);
const storedMarkup = async (id: string) => {
	const content = await getBookContent(id);
	return content?.markup ? parseBookMarkup(content.markup, content.content) : null;
};

let backup: File;
beforeAll(async () => {
	await seedSource();
	backup = await exportBackup();
});
beforeEach(() => {
	saveOriginalFile.mockClear();
	saveClaimedOriginal.mockClear();
	claimedBytes.length = 0;
});

describe("backup format 2", () => {
	it("holds a picture and an original many books share once", async () => {
		const zip = await JSZip.loadAsync(await backup.arrayBuffer());
		expect(Object.keys(zip.files).filter((n) => n.startsWith("blobs/"))).toEqual([
			`blobs/${sha(PNG)}.png`,
		]);
		expect(Object.keys(zip.files).filter((n) => n.startsWith("originals/"))).toEqual([
			`originals/${sha(ORIGINAL)}.epub`,
		]);
		const manifest = JSON.parse((await zip.file("manifest.json")?.async("string")) ?? "{}");
		expect(manifest).toMatchObject({ version: 3, blobs: [sha(PNG)], counts: { images: 3 } });
		expect(await zip.file("books/a1a1a1a1/markup.json")?.async("string")).toBe(
			serializeBookMarkup(MARKUP),
		);
		expect(zip.file("books/a2a2a2a2/markup.json")).toBeNull();
	});

	it("restores styling, figures and positions on a fresh install, the shared picture held once", async () => {
		useLibrary(true);
		const native = vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(true);
		onTestFinished(() => native.mockRestore());
		const summary = await restore(backup);
		expect(summary).toMatchObject({ booksAdded: 3, imagesFailed: 0, originalsRestored: 2 });

		expect(await storedMarkup("a1a1a1a1")).toEqual(MARKUP);
		expect((await queries.getBook("a1a1a1a1"))?.wordPosition).toBe(4);
		expect([...stored.keys()]).toEqual([sha(PNG)]);
		for (const id of ["a1a1a1a1", "a2a2a2a2", "a3a3a3a3"]) {
			expect(await anchorKeys(id)).toEqual([sha(PNG)]);
			expect(await getBookImages(id)).toEqual([
				{ bookId: id, key: sha(PNG), mime: "image/png", width: 2, height: 3, isLineArt: true },
			]);
			expect(await bookImageDataUrl(id, sha(PNG), memory)).toBe(dataUrl);
		}
		expect(current.raw.prepare("SELECT count(*) AS n FROM book_images").get()).toEqual({ n: 0 });
		expect(saveOriginalFile).not.toHaveBeenCalled();
		expect(saveClaimedOriginal.mock.calls[0]?.[1]).toMatchObject({
			sha256: sha(ORIGINAL),
			extension: "epub",
		});
		expect(Buffer.from(claimedBytes[0] ?? [])).toEqual(ORIGINAL);
	});

	it("keeps the pictures as rows by the backup's key where there is no blob store", async () => {
		useLibrary(false);
		await restore(backup);
		expect(await storedMarkup("a1a1a1a1")).toEqual(MARKUP);
		expect(await getBookImageData("a1a1a1a1", sha(PNG))).toBe(dataUrl);
		expect(await getBookImageData("a3a3a3a3", "/i/map.png")).toBe(dataUrl);
		expect(await anchorKeys("a3a3a3a3")).toEqual(["/i/map.png"]);
	});

	it("skips a picture whose bytes do not match their hash, and markup that does not fit the text", async () => {
		const zip = await JSZip.loadAsync(await backup.arrayBuffer());
		zip.file(`blobs/${sha(PNG)}.png`, new Uint8Array([0x89, 0x50, 0x4e, 0x47, 9, 9, 9, 9]));
		zip.file(
			"books/a1a1a1a1/markup.json",
			JSON.stringify({ ...MARKUP, marks: [{ type: "em", start: 0, end: 9e6 }] }),
		);
		useLibrary(true);
		const summary = await restore(await zipFile(zip));
		expect(summary).toMatchObject({ booksAdded: 3, imagesFailed: 3 });
		expect(stored.size).toBe(0);
		expect((await getBookContent("a1a1a1a1"))?.content).toBe(CONTENT);
		expect(await storedMarkup("a1a1a1a1")).toBeNull();
	});

	it("adds the blob a book already here lacks, and a legacy book's picture as its row", async () => {
		const library = useLibrary(true);
		await restore(backup);
		library.raw.exec("DELETE FROM book_blobs WHERE book_id = 'a1a1a1a1'");
		library.raw.exec(
			'UPDATE book_content SET image_anchors = \'[{"word":4,"key":"/i/map.png","alt":"map"}]\' WHERE book_id = \'a3a3a3a3\'',
		);
		library.raw.exec("DELETE FROM book_blobs WHERE book_id = 'a3a3a3a3'");
		const summary = await restore(backup);
		expect(summary.imagesFailed).toBe(0);
		expect((await getBookImages("a1a1a1a1")).map((i) => i.key)).toEqual([sha(PNG)]);
		expect(await getBookImageData("a3a3a3a3", "/i/map.png")).toBe(dataUrl);
		expect((await queries.getBook("a1a1a1a1"))?.wordPosition).toBe(4);
	});
});

describe("a format 1 backup", () => {
	it("restores as before where there is no blob store", async () => {
		const v1 = await asFormat1(backup);
		useLibrary(false);
		const native = vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(true);
		onTestFinished(() => native.mockRestore());
		expect(await restore(v1)).toMatchObject({
			booksAdded: 3,
			imagesFailed: 0,
			originalsRestored: 2,
		});
		expect(await getBookImageData("a3a3a3a3", "/i/map.png")).toBe(dataUrl);
		expect(await getBookImageData("a1a1a1a1", sha(PNG))).toBe(dataUrl);
		expect(await storedMarkup("a1a1a1a1")).toBeNull();
		expect((await queries.getBook("a1a1a1a1"))?.wordPosition).toBe(4);
		expect(saveOriginalFile).toHaveBeenCalledTimes(2);
		expect(saveClaimedOriginal).not.toHaveBeenCalled();
	});

	it("puts its pictures into the blob store, anchors rekeyed", async () => {
		useLibrary(true);
		await restore(await asFormat1(backup));
		expect(await anchorKeys("a3a3a3a3")).toEqual([sha(PNG)]);
		expect(await bookImageDataUrl("a3a3a3a3", sha(PNG), memory)).toBe(dataUrl);
		expect(current.raw.prepare("SELECT count(*) AS n FROM book_images").get()).toEqual({ n: 0 });
	});
});

describe("backup format 3", () => {
	const entries = () =>
		current.raw
			.prepare(
				"SELECT id, title, author, series_index AS seriesIndex, deleted FROM collection_entries",
			)
			.all();

	it("restores a collection's missing entries", async () => {
		useLibrary(true);
		await restore(backup);
		expect(entries()).toEqual([
			{ id: "e000000000000001", title: "Missing", author: "Someone", seriesIndex: 2, deleted: 0 },
		]);
	});

	it("a format 2 backup, which has none, restores its collections as before", async () => {
		const zip = await JSZip.loadAsync(await backup.arrayBuffer());
		const manifest = JSON.parse((await zip.file("manifest.json")?.async("string")) ?? "{}");
		zip.file("manifest.json", JSON.stringify({ ...manifest, version: 2 }));
		zip.remove("data/collectionEntries.json");
		useLibrary(true);
		await restore(await zipFile(zip));
		expect(entries()).toEqual([]);
		expect(
			current.raw
				.prepare("SELECT collection_id, book_id, series_index FROM collection_books")
				.all(),
		).toEqual([{ collection_id: "c1", book_id: "a1a1a1a1", series_index: 1 }]);
	});
});
