// @vitest-environment node
import { createHash } from "node:crypto";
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
	Capacitor: {
		isNativePlatform: () => isNative,
		getPlatform: () => "web",
		convertFileSrc: (uri: string) => uri,
	},
}));

/** Directory.Data as a map from path to bytes, with each file's mtime. */
const disk = vi.hoisted(() => new Map<string, { bytes: Uint8Array; mtime: number }>());
const fs = vi.hoisted(() => {
	const bytesOf = (base64: string) => new Uint8Array(Buffer.from(base64, "base64"));
	const missing = () =>
		Object.assign(new Error("File does not exist"), { code: "OS-PLUG-FILE-0008" });
	return {
		mkdir: vi.fn(async () => {}),
		writeFile: vi.fn(async ({ path, data }: { path: string; data: string }) => {
			disk.set(path, { bytes: bytesOf(data), mtime: Date.now() });
		}),
		appendFile: vi.fn(async ({ path, data }: { path: string; data: string }) => {
			const prev = disk.get(path)?.bytes ?? new Uint8Array();
			const next = bytesOf(data);
			const joined = new Uint8Array(prev.length + next.length);
			joined.set(prev);
			joined.set(next, prev.length);
			disk.set(path, { bytes: joined, mtime: Date.now() });
		}),
		rename: vi.fn(async ({ from, to }: { from: string; to: string }) => {
			const file = disk.get(from);
			if (!file) throw missing();
			disk.delete(from);
			disk.set(to, file);
		}),
		deleteFile: vi.fn(async ({ path }: { path: string }) => {
			if (!disk.delete(path)) throw missing();
		}),
		stat: vi.fn(async ({ path }: { path: string }) => {
			if (!disk.has(path)) throw missing();
			return {};
		}),
		readdir: vi.fn(async ({ path }: { path: string }) => ({
			files: [...disk.entries()]
				.filter(([p]) => p.startsWith(`${path}/`))
				.map(([p, f]) => ({ name: p.slice(path.length + 1), type: "file", mtime: f.mtime })),
		})),
		rmdir: vi.fn(async ({ path }: { path: string }) => {
			for (const p of [...disk.keys()]) if (p.startsWith(`${path}/`)) disk.delete(p);
		}),
		getUri: vi.fn(async ({ path }: { path: string }) => ({ uri: `mem://${path}` })),
	};
});
vi.mock("@capacitor/filesystem", () => ({ Directory: { Data: "DATA" }, Filesystem: fs }));
vi.stubGlobal("fetch", async (uri: string) => {
	const file = disk.get(uri.replace("mem://", ""));
	return file
		? new Response(file.bytes.slice().buffer)
		: new Response(null, { status: 404, statusText: "missing" });
});

/** A minimal OPFS: directories of in-memory files, enough for the web backend. */
class FakeFile {
	constructor(
		public bytes: Uint8Array,
		public lastModified: number,
	) {}
}
class FakeDir {
	kind = "directory" as const;
	children = new Map<string, FakeDir | FakeFileHandle>();
	async getDirectoryHandle(name: string, opts?: { create?: boolean }) {
		let child = this.children.get(name);
		if (!child && opts?.create) {
			child = new FakeDir();
			this.children.set(name, child);
		}
		if (!(child instanceof FakeDir)) throw new DOMException("missing", "NotFoundError");
		return child;
	}
	async getFileHandle(name: string, opts?: { create?: boolean }) {
		let child = this.children.get(name);
		if (!child && opts?.create) {
			child = new FakeFileHandle();
			child.parent = this;
			this.children.set(name, child);
		}
		if (!(child instanceof FakeFileHandle)) throw new DOMException("missing", "NotFoundError");
		return child;
	}
	async removeEntry(name: string) {
		if (!this.children.delete(name)) throw new DOMException("missing", "NotFoundError");
	}
	async *entries() {
		yield* this.children.entries();
	}
}
class FakeFileHandle {
	kind = "file" as const;
	parent: FakeDir | null = null;
	async move(dir: FakeDir, name: string) {
		for (const [key, child] of this.parent?.children ?? []) {
			if (child === this) this.parent?.children.delete(key);
		}
		dir.children.set(name, this);
		this.parent = dir;
	}
	file = new FakeFile(new Uint8Array(), Date.now());
	static failNextWrite = false;
	async getFile() {
		const { bytes, lastModified } = this.file;
		return { lastModified, arrayBuffer: async () => bytes.slice().buffer };
	}
	async createWritable() {
		let pending = new Uint8Array();
		return {
			write: async (data: ArrayBuffer) => {
				if (FakeFileHandle.failNextWrite) {
					FakeFileHandle.failNextWrite = false;
					throw new DOMException("full", "QuotaExceededError");
				}
				pending = new Uint8Array(data);
			},
			close: async () => {
				this.file = new FakeFile(pending, Date.now());
			},
			abort: async () => {},
		};
	}
}
let opfs = new FakeDir();
vi.stubGlobal("navigator", { storage: { getDirectory: async () => opfs } });

vi.mock("../../telemetry", () => ({ reportEvent: vi.fn(), errorMessage: String }));

const { removeBook, saveOriginalFile, buildImportedBookRow } = await import(
	"../../book-import/commit"
);
const { readOriginalFile } = await import("../../book-import/sources/read-file");
const { compareEdition, moveLegacyOriginals, sweepOriginals, webBackend } = await import("..");
const { addBookWithContent, getBook, deleteBook } = await import("../../db/queries/books");
const { IMPORTER_VERSION } = await import("@lesefluss/book-import");

const EPUB = new Uint8Array([80, 75, 3, 4, 1, 2, 3]).buffer;
const sha = (bytes: ArrayBuffer) =>
	createHash("sha256").update(new Uint8Array(bytes)).digest("hex");
const STORED = `originals/${sha(EPUB)}.epub`;

const seed = (id: string, overrides: Record<string, unknown> = {}) =>
	addBookWithContent(
		{
			id,
			title: id,
			fileFormat: "epub",
			filePath: null,
			size: 3,
			isActive: false,
			addedAt: 1,
			updatedAt: 1,
			metadataUpdatedAt: 1,
			...overrides,
		},
		"one two three",
		null,
		null,
		null,
		null,
	);

beforeEach(() => {
	isNative = true;
	disk.clear();
	for (const mock of Object.values(fs)) mock.mockClear();
	opfs = new FakeDir();
	raw.exec("DELETE FROM book_content; DELETE FROM books;");
});

describe("keeping an import's original", () => {
	it("records the importer version on every imported row", () => {
		const row = buildImportedBookRow(
			{ title: "T", content: "x", fileFormat: "epub" },
			{},
			undefined,
			{ id: "r", addedAt: 1, size: 1 },
		);
		expect(row.importerVersion).toBe(IMPORTER_VERSION);
	});

	it("on Android stores the file under its hash and records hash and format", async () => {
		await seed("n1");
		expect(await saveOriginalFile("n1", { bytes: EPUB, extension: "epub" })).toBe(STORED);
		const book = await getBook("n1");
		expect(book).toMatchObject({
			filePath: STORED,
			originalSha256: sha(EPUB),
			originalFormat: "epub",
			updatedAt: 1,
		});
		expect([...disk.keys()]).toEqual([STORED]);
		expect(new Uint8Array(await readOriginalFile(STORED))).toEqual(new Uint8Array(EPUB));
	});

	it("on the web stores the file in OPFS and reads it back", async () => {
		isNative = false;
		await seed("w1");
		expect(await saveOriginalFile("w1", { bytes: EPUB, extension: "epub" })).toBe(STORED);
		expect((await getBook("w1"))?.originalSha256).toBe(sha(EPUB));
		expect(disk.size).toBe(0);
		expect(new Uint8Array(await readOriginalFile(STORED))).toEqual(new Uint8Array(EPUB));
	});

	it("on the web leaves no file behind when the write fails", async () => {
		isNative = false;
		await seed("w2");
		FakeFileHandle.failNextWrite = true;
		expect(await saveOriginalFile("w2", { bytes: EPUB, extension: "epub" })).toBeNull();
		expect((await getBook("w2"))?.filePath).toBeNull();
		expect(await webBackend.list()).toEqual([]);
	});

	it("on Android a failed chunk leaves no file under the final name", async () => {
		await seed("n2");
		fs.appendFile.mockRejectedValueOnce(new Error("disk full"));
		const big = new Uint8Array(3 * 1024 * 1024 + 5).buffer;
		expect(await saveOriginalFile("n2", { bytes: big, extension: "epub" })).toBeNull();
		expect([...disk.keys()]).toEqual([]);
	});

	it("drops the file again when the book was deleted while it was written", async () => {
		await seed("n3");
		await deleteBook("n3");
		expect(await saveOriginalFile("n3", { bytes: EPUB, extension: "epub" })).toBeNull();
		expect(disk.size).toBe(0);
	});
});

describe("saving one file twice at once", () => {
	it("writes it once, in one piece, and both books record it", async () => {
		await seed("p1");
		await seed("p2");
		const big = new Uint8Array(3 * 1024 * 1024 + 7).map((_, k) => k % 251).buffer;
		const path = `originals/${sha(big)}.epub`;
		const [first, second] = await Promise.all([
			saveOriginalFile("p1", { bytes: big, extension: "epub" }),
			saveOriginalFile("p2", { bytes: big, extension: "epub" }),
		]);
		expect([first, second]).toEqual([path, path]);
		expect([...disk.keys()]).toEqual([path]);
		expect(sha(disk.get(path)?.bytes.slice().buffer ?? new ArrayBuffer(0))).toBe(sha(big));
		expect(fs.writeFile).toHaveBeenCalledTimes(1);
	});

	it("on the web never shows a partial file under the hash name", async () => {
		isNative = false;
		await seed("p3");
		FakeFileHandle.failNextWrite = true;
		await saveOriginalFile("p3", { bytes: EPUB, extension: "epub" });
		await seed("p4");
		expect(await saveOriginalFile("p4", { bytes: EPUB, extension: "epub" })).toBe(STORED);
		expect(new Uint8Array(await readOriginalFile(STORED))).toEqual(new Uint8Array(EPUB));
		expect((await webBackend.list()).map((f) => f.name)).toEqual([
			STORED.slice("originals/".length),
		]);
	});
});

describe("deleting books that use an original", () => {
	it("keeps the shared file until the last book using it is deleted", async () => {
		await seed("d1");
		await seed("d2");
		await saveOriginalFile("d1", { bytes: EPUB, extension: "epub" });
		await saveOriginalFile("d2", { bytes: EPUB, extension: "epub" });
		expect([...disk.keys()]).toEqual([STORED]);

		await removeBook({ id: "d1", filePath: STORED });
		expect(disk.has(STORED)).toBe(true);
		await removeBook({ id: "d2", filePath: STORED });
		expect(disk.has(STORED)).toBe(false);
	});

	it("removes the OPFS file of the last book on the web", async () => {
		isNative = false;
		await seed("d3");
		await saveOriginalFile("d3", { bytes: EPUB, extension: "epub" });
		await removeBook({ id: "d3", filePath: STORED });
		expect(await webBackend.list()).toEqual([]);
	});

	it("sweeps files no live book references, sparing young and referenced ones", async () => {
		const now = Date.now();
		const old = now - 60 * 60 * 1000;
		await seed("live", { filePath: "originals/aaa.epub" });
		await seed("gone", { filePath: "originals/bbb.epub" });
		await deleteBook("gone");
		disk.set("originals/aaa.epub", { bytes: new Uint8Array(1), mtime: old });
		disk.set("originals/bbb.epub", { bytes: new Uint8Array(1), mtime: old });
		disk.set("originals/ccc.epub", { bytes: new Uint8Array(1), mtime: now - 1000 });

		expect(await sweepOriginals(undefined, now)).toBe(1);
		expect([...disk.keys()].sort()).toEqual(["originals/aaa.epub", "originals/ccc.epub"]);
	});
});

describe("after an Android update", () => {
	it("moves pre-3.0 originals into the store and the books still find them", async () => {
		const other = new Uint8Array([9, 9, 9]).buffer;
		await seed("u1", { filePath: "books/u1.epub" });
		await seed("u2", { filePath: "books/u2.epub" });
		await seed("u3", { filePath: "books/u3.epub" });
		await deleteBook("u3");
		disk.set("books/u1.epub", { bytes: new Uint8Array(EPUB), mtime: 1 });
		disk.set("books/u2.epub", { bytes: new Uint8Array(other), mtime: 1 });
		disk.set("books/u3.epub", { bytes: new Uint8Array(1), mtime: 1 });

		expect(await moveLegacyOriginals()).toEqual({ moved: 2, failed: 0 });

		const u1 = await getBook("u1");
		expect(u1).toMatchObject({ filePath: STORED, originalSha256: sha(EPUB), updatedAt: 1 });
		const u2 = await getBook("u2");
		expect(u2?.filePath).toBe(`originals/${sha(other)}.epub`);
		expect((await getBook("u3"))?.filePath).toBeNull();
		expect([...disk.keys()].sort()).toEqual([STORED, `originals/${sha(other)}.epub`].sort());
		expect(new Uint8Array(await readOriginalFile(u1?.filePath ?? ""))).toEqual(
			new Uint8Array(EPUB),
		);
	});

	it("clears the path of a book deleted before 3.0 whose file is already gone", async () => {
		await seed("u7", { filePath: "books/u7.epub" });
		await deleteBook("u7");
		expect(await moveLegacyOriginals()).toEqual({ moved: 0, failed: 0 });
		expect((await getBook("u7"))?.filePath).toBeNull();
		expect(fs.rmdir).toHaveBeenCalledWith(expect.objectContaining({ path: "books" }));
	});

	it("leaves the books dir alone on a later start, once no book names it", async () => {
		await seed("u8", { filePath: "books/u8.epub" });
		await deleteBook("u8");
		await moveLegacyOriginals();
		fs.rmdir.mockClear();
		expect(await moveLegacyOriginals()).toEqual({ moved: 0, failed: 0 });
		expect(fs.rmdir).not.toHaveBeenCalled();
	});

	it("keeps the old path of a file it cannot read, and the books dir with it", async () => {
		await seed("u4", { filePath: "books/u4.epub" });
		expect(await moveLegacyOriginals()).toEqual({ moved: 0, failed: 1 });
		expect((await getBook("u4"))?.filePath).toBe("books/u4.epub");
		expect(fs.rmdir).not.toHaveBeenCalledWith(expect.objectContaining({ path: "books" }));
	});

	it("folds a legacy file into an existing entry with the same content", async () => {
		await seed("u5");
		await saveOriginalFile("u5", { bytes: EPUB, extension: "epub" });
		await seed("u6", { filePath: "books/u6.epub" });
		disk.set("books/u6.epub", { bytes: new Uint8Array(EPUB), mtime: 1 });

		expect(await moveLegacyOriginals()).toEqual({ moved: 1, failed: 0 });
		expect((await getBook("u6"))?.filePath).toBe(STORED);
		expect([...disk.keys()]).toEqual([STORED]);
	});
});

describe("compareEdition", () => {
	it("tells a re-downloaded catalog EPUB of a changed edition from the same one", async () => {
		await seed("c1", { catalogId: "pg-1", source: "gutenberg" });
		await saveOriginalFile("c1", { bytes: EPUB, extension: "epub" });
		const book = await getBook("c1");
		if (!book) throw new Error("seed failed");
		const reissued = new Uint8Array([...new Uint8Array(EPUB), 0]).buffer;
		expect(await compareEdition(book, EPUB.slice(0))).toBe("same");
		expect(await compareEdition(book, reissued)).toBe("changed");
	});

	it("does not call a book without a recorded hash a new edition", async () => {
		expect(await compareEdition({ originalSha256: null }, EPUB)).toBe("unknown");
	});
});
