// @vitest-environment node
import { createHash } from "node:crypto";
import type { BookPayload } from "@lesefluss/book-import";
import { parseBookMarkup, textOffset } from "@lesefluss/core";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "../../db/__tests__/test-db";
import type { BlobBackend } from "..";

const { db, raw, close } = createTestDb();
vi.mock("../../db/index", () => ({
	get db() {
		return db;
	},
}));
afterAll(close);

vi.mock("@capacitor/core", () => ({
	Capacitor: {
		isNativePlatform: () => true,
		getPlatform: () => "ios",
		convertFileSrc: (uri: string) => uri,
	},
}));
vi.mock("../../telemetry", () => ({ reportEvent: vi.fn(), errorMessage: String }));
const download = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => null));
vi.mock("../../sync/blobs", () => ({ downloadBookBlob: download }));

/** The `Directory.Data blobs/` store, in memory. */
const stored = vi.hoisted(() => new Map<string, { bytes: ArrayBuffer; modifiedAt: number }>());
const writes = vi.hoisted(() => ({ count: 0 }));
vi.mock("../../originals/native", () => {
	const memory: BlobBackend = {
		has: async (name) => stored.has(name),
		write: async (name, bytes) => {
			writes.count++;
			stored.set(name, { bytes, modifiedAt: Date.now() });
		},
		read: async (name) => {
			const file = stored.get(name);
			if (!file) throw new Error(`${name} missing`);
			return file.bytes;
		},
		remove: async (name) => {
			stored.delete(name);
		},
		list: async () => [...stored].map(([name, f]) => ({ name, modifiedAt: f.modifiedAt })),
	};
	return { dataDirFileStore: () => memory, nativeBackend: memory };
});

const { commitBook, removeBook } = await import("../../book-import/commit");
const { createBookImageLoader, sweepBlobs } = await import("..");
const { deleteOrphanedContentRows, getBookContent, getBookImages, hardDeleteBook } = await import(
	"../../db/queries/books"
);
const { addBookBlob } = await import("../../db/queries/book-blobs");
const { queries: imageQueries } = await import("../../db/queries");

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
const SHA = createHash("sha256").update(PNG).digest("hex");
const DATA_URL = `data:image/png;base64,${PNG.toString("base64")}`;

/** A book-format payload whose two image files hold the same bytes. */
function illustrated(title: string): BookPayload {
	const content = "Before. After.";
	return {
		title,
		content,
		fileFormat: "epub",
		images: [
			{
				key: "OEBPS/a.png",
				mime: "image/png",
				dataUrl: DATA_URL,
				width: 40,
				height: 20,
				isLineArt: false,
			},
			{
				key: "OEBPS/b.png",
				mime: "image/png",
				dataUrl: DATA_URL,
				width: 40,
				height: 20,
				isLineArt: false,
			},
		],
		imageAnchors: [
			{ startByte: 8, key: "OEBPS/a.png", alt: "A" },
			{ startByte: 8, key: "OEBPS/b.png", alt: "B" },
		],
		markup: {
			formatVersion: 1,
			blocks: [],
			marks: [],
			headings: [],
			chapters: [],
			imageAnchors: [
				{ at: textOffset(8), image: "OEBPS/a.png", alt: "A" },
				{ at: textOffset(8), image: "OEBPS/b.png", alt: "B" },
			],
			pageBreaks: [],
		},
	};
}

const commit = async (title: string) =>
	(await commitBook(illustrated(title), {}, undefined, { awaitBackgroundWork: true })).id;

beforeEach(() => {
	stored.clear();
	writes.count = 0;
	raw.exec(
		"DELETE FROM book_blobs; DELETE FROM book_images; DELETE FROM book_content; DELETE FROM books;",
	);
});

describe("book image blobs", () => {
	it("keys a book-format import's images by sha256 and stores each content once", async () => {
		const id = await commit("one");
		expect([...stored.keys()]).toEqual([SHA]);
		expect(await getBookImages(id)).toEqual([
			{ bookId: id, key: SHA, mime: "image/png", width: 40, height: 20, isLineArt: false },
		]);
		expect(raw.prepare("SELECT count(*) AS n FROM book_images").get()).toEqual({ n: 0 });
		const markup = parseBookMarkup((await getBookContent(id))?.markup ?? "");
		expect(markup?.imageAnchors.map((a) => [a.image, a.alt])).toEqual([
			[SHA, "A"],
			[SHA, "B"],
		]);
	});

	it("stores an image two books share once, and deleting one book keeps it for the other", async () => {
		const first = await commit("first");
		const second = await commit("second");
		expect(writes.count).toBe(1);
		expect([...stored.keys()]).toEqual([SHA]);

		await removeBook({ id: first, filePath: null });
		expect(stored.has(SHA)).toBe(true);
		expect(await getBookImages(second)).toHaveLength(1);

		await removeBook({ id: second, filePath: null });
		expect(stored.size).toBe(0);
	});

	it("sweeps a blob a sync-pulled delete left without a book", async () => {
		const id = await commit("pulled");
		await hardDeleteBook(id);
		expect(stored.has(SHA)).toBe(true);
		expect(await sweepBlobs(undefined, Date.now() + 11 * 60 * 1000)).toBe(1);
		expect(stored.size).toBe(0);
	});

	it("records no blob on a book deleted while its images were landing", async () => {
		const id = await commit("gone");
		await hardDeleteBook(id);
		expect(
			await addBookBlob({ bookId: id, sha256: SHA, mime: "image/png", width: 1, height: 1 }),
		).toBe(false);
		expect(raw.prepare("SELECT count(*) AS n FROM book_blobs").get()).toEqual({ n: 0 });
	});

	const blobRow = (bookId: string) => ({
		bookId,
		sha256: SHA,
		mime: "image/png",
		width: 1,
		height: 1,
	});
	const blobRowsOf = (bookId: string) =>
		raw.prepare("SELECT count(*) AS n FROM book_blobs WHERE book_id = ?").get(bookId);

	it("records no blob on a tombstoned book", async () => {
		const id = await commit("tombstoned");
		raw.prepare("DELETE FROM book_blobs WHERE book_id = ?").run(id);
		raw.prepare("UPDATE books SET deleted = 1 WHERE id = ?").run(id);
		expect(await addBookBlob(blobRow(id))).toBe(false);
		expect(blobRowsOf(id)).toEqual({ n: 0 });
	});

	it("takes its row back when the book is tombstoned between the check and the insert", async () => {
		const id = await commit("racing");
		raw.prepare("DELETE FROM book_blobs WHERE book_id = ?").run(id);
		const insert = db.insert.bind(db);
		vi.spyOn(db, "insert").mockImplementationOnce((table) => {
			raw.prepare("UPDATE books SET deleted = 1 WHERE id = ?").run(id);
			return insert(table);
		});
		expect(await addBookBlob(blobRow(id))).toBe(false);
		expect(blobRowsOf(id)).toEqual({ n: 0 });
	});

	it("counts a tombstoned book's blob rows as orphaned", async () => {
		const id = await commit("leftover");
		raw.prepare("UPDATE books SET deleted = 1 WHERE id = ?").run(id);
		await deleteOrphanedContentRows();
		expect(blobRowsOf(id)).toEqual({ n: 0 });
	});

	it("hands the reader one object URL per image and revokes them all on release", async () => {
		const id = await commit("reader");
		const made: string[] = [];
		const revoked: string[] = [];
		vi.spyOn(URL, "createObjectURL").mockImplementation(() => {
			made.push(`blob:${made.length}`);
			return made[made.length - 1];
		});
		vi.spyOn(URL, "revokeObjectURL").mockImplementation((url) => void revoked.push(url));
		const loader = createBookImageLoader(id);
		expect(await loader.load(SHA)).toBe("blob:0");
		expect(await loader.load(SHA)).toBe("blob:0");
		expect(await loader.load("not-a-hash")).toBeNull();
		loader.release();
		await Promise.resolve();
		await Promise.resolve();
		expect(revoked).toEqual(["blob:0"]);
	});

	it("asks the server for a hash-keyed image the book does not record, and never for a legacy key", async () => {
		download.mockClear();
		const loader = createBookImageLoader("synced-elsewhere");
		const other = "d".repeat(64);
		expect(await loader.load(other)).toBeNull();
		expect(download).toHaveBeenCalledWith("synced-elsewhere", other, expect.anything());
		download.mockClear();
		expect(await loader.load("OEBPS/a.png")).toBeNull();
		expect(download).not.toHaveBeenCalled();
	});

	it("loads a missed blob once a repair has stored it, without asking the server again (LESE-432.10)", async () => {
		vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:repaired");
		const id = await commit("torn");
		raw.exec("DELETE FROM book_blobs");
		const loader = createBookImageLoader(id);
		expect(await loader.load(SHA)).toBeNull();
		download.mockClear();
		await addBookBlob({
			bookId: id,
			sha256: SHA,
			mime: "image/png",
			width: 40,
			height: 20,
			isLineArt: false,
		});
		expect(await loader.load(SHA)).toBe("blob:repaired");
		expect(download).not.toHaveBeenCalled();
	});

	it("keeps no miss of an archive image, so a row a repair writes later loads (LESE-302.1)", async () => {
		const getBookImageData = vi.spyOn(imageQueries, "getBookImageData");
		const loader = createBookImageLoader("repaired-later");
		getBookImageData.mockResolvedValueOnce(null);
		expect(await loader.load("OEBPS/late.png")).toBeNull();
		getBookImageData.mockResolvedValueOnce(DATA_URL);
		expect(await loader.load("OEBPS/late.png")).toBe(DATA_URL);
		download.mockClear();
		const missingBlob = "e".repeat(64);
		await loader.load(missingBlob);
		await loader.load(missingBlob);
		expect(download, "a missing blob is asked for once").toHaveBeenCalledOnce();
		getBookImageData.mockRestore();
	});
});
