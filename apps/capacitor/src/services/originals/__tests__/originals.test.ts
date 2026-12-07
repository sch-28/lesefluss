// @vitest-environment node
import { createHash } from "node:crypto";
import { ZIP_LIMITS } from "@lesefluss/book-import/comic/zip";
import { PAGE_FILE_CAPS } from "@lesefluss/core";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "../../db/__tests__/test-db";

const { db, raw, close } = createTestDb();
const hashing = vi.hoisted(() => ({ skip: false }));
// The copy-limit test streams up to the largest page-file cap; hashing all of it would only cost time.
vi.mock("../paths", async (actual) => {
	const paths = await actual<typeof import("../paths")>();
	return {
		...paths,
		createSha256: () => (hashing.skip ? { update: () => {}, hex: () => "" } : paths.createSha256()),
	};
});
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
	registerPlugin: () => originalImport,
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
			const file = disk.get(path);
			if (!file) throw missing();
			return { size: file.bytes.length };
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
/** The native OriginalImport plugin over the same disk: a picked URI is a disk key. */
const originalImport = vi.hoisted(() => {
	const plugin = {
		free: Number.POSITIVE_INFINITY,
		copies: 0,
		copy: vi.fn(async ({ from, to }: { from: string; to: string; id: string }) => {
			plugin.copies++;
			const file = disk.get(from);
			if (!file) throw new Error("COPY_FAILED");
			disk.set(to, { bytes: file.bytes.slice(), mtime: Date.now() });
			const { createHash } = await import("node:crypto");
			return {
				sha256: createHash("sha256").update(file.bytes).digest("hex"),
				size: file.bytes.length,
			};
		}),
		/** Stands in for libarchive: the "CBZ" is the .cbr's bytes behind a zip signature. */
		convertCbr: vi.fn(async ({ from, to }: { from: string; to: string; id: string }) => {
			const file = disk.get(from);
			if (!file) throw new Error("FILE_READ_FAILED");
			const cbz = new Uint8Array([80, 75, 3, 4, ...file.bytes]);
			disk.set(to, { bytes: cbz, mtime: Date.now() });
			const { createHash } = await import("node:crypto");
			const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
			return { sha256: hash(cbz), sourceSha256: hash(file.bytes), size: cbz.length };
		}),
		cancel: vi.fn(async () => {}),
		freeBytes: vi.fn(async () => ({ bytes: plugin.free })),
		addListener: vi.fn(
			async (_event: string, _cb: (data: { id: string; bytes: number }) => void) => ({
				remove: async () => {},
			}),
		),
	};
	return plugin;
});
const parseMock = vi.hoisted(() => vi.fn());
vi.mock("../../book-import/pipeline", () => ({ parse: parseMock }));
/** Range reads the local server answered, and a way to make one of them fail. */
const served = {
	ranges: 0,
	whole: 0,
	failRangeAt: Number.POSITIVE_INFINITY,
	/** Answer with a Content-Range shifted this far, or naming a total this far off. */
	shiftStart: 0,
	shiftTotal: 0,
	/** Send the rest of the file after the range, as a server ignoring the end would. */
	overrun: false,
};
vi.stubGlobal("fetch", async (uri: string, init?: RequestInit) => {
	const file = disk.get(uri.replace("mem://", ""));
	if (!file) return new Response(null, { status: 404, statusText: "missing" });
	const range = /^bytes=(\d+)-(\d+)$/.exec(
		(init?.headers as Record<string, string> | undefined)?.Range ?? "",
	);
	if (!range) {
		served.whole++;
		return new Response(file.bytes.slice().buffer);
	}
	if (++served.ranges >= served.failRangeAt) throw new TypeError("app killed");
	const start = Number(range[1]);
	const end = Math.min(Number(range[2]), file.bytes.length - 1);
	const body = file.bytes.slice(start, served.overrun ? undefined : end + 1);
	const named = `bytes ${start + served.shiftStart}-${end}/${file.bytes.length + served.shiftTotal}`;
	return new Response(body.buffer, { status: 206, headers: { "Content-Range": named } });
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
		return {
			lastModified,
			size: bytes.length,
			arrayBuffer: async () => bytes.slice().buffer,
			slice: (start: number, end: number) => ({
				arrayBuffer: async () => bytes.slice(start, end).buffer,
			}),
		};
	}
	async createWritable() {
		let pending = new Uint8Array();
		return {
			write: async (data: Uint8Array) => {
				if (FakeFileHandle.failNextWrite) {
					FakeFileHandle.failNextWrite = false;
					throw new DOMException("full", "QuotaExceededError");
				}
				const joined = new Uint8Array(pending.length + data.byteLength);
				joined.set(pending);
				joined.set(data, pending.length);
				pending = joined;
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

const { commitBook, removeBook, saveClaimedOriginal, saveOriginalFile, buildImportedBookRow } =
	await import("../../book-import/commit");
const { parsePickedFile } = await import("../../book-import/stored");
const { convertCbrNative, copyNative, copyWeb, COPY_MAX_BYTES } = await import("../stream");
const { adoptPart } = await import("..");
const { readOriginalFile } = await import("../../book-import/sources/read-file");
const {
	compareEdition,
	fillMissingFingerprints,
	moveLegacyOriginals,
	openOriginal,
	sha256OfRanges,
	sweepOriginals,
	webBackend,
	writeOriginal,
} = await import("..");
const { nativeBackend } = await import("../native");
const { createSha256 } = await import("../paths");
const { holdOriginal, serialized } = await import("../locks");
const { addBookWithContent, getBook, deleteBook } = await import("../../db/queries/books");
const { IMPORTER_VERSION } = await import("@lesefluss/book-import");

const EPUB = new Uint8Array([80, 75, 3, 4, 1, 2, 3]).buffer;
const sha = (bytes: ArrayBuffer) =>
	createHash("sha256").update(new Uint8Array(bytes)).digest("hex");
const STORED = `originals/${sha(EPUB)}.epub`;
const nameOf = (path: string) => path.slice("originals/".length);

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
	Object.assign(served, {
		ranges: 0,
		whole: 0,
		failRangeAt: Number.POSITIVE_INFINITY,
		shiftStart: 0,
		shiftTotal: 0,
		overrun: false,
	});
	raw.exec("DELETE FROM book_content; DELETE FROM books;");
	Object.assign(originalImport, { free: Number.POSITIVE_INFINITY, copies: 0 });
	parseMock.mockReset();
	parseMock.mockImplementation(async (input: { kind: string }) => ({
		payload: { title: "Big", content: "one two three", fileFormat: "pdf" },
		extras: {},
		input,
	}));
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

describe("a restore's original, read in pieces", () => {
	const claimed = (bytes: Uint8Array, sha256 = sha(EPUB)) => ({
		sha256,
		size: bytes.length,
		extension: "epub",
		chunks: async function* () {
			yield bytes.subarray(0, 3);
			yield bytes.subarray(3);
		},
	});

	it("on Android is stored under its hash and recorded on the row (LESE-264.7)", async () => {
		await seed("k1", { positionUnit: "page", wordPosition: 2_250 });
		expect(await saveClaimedOriginal("k1", claimed(new Uint8Array(EPUB)), "epub")).toBe(STORED);
		expect(await getBook("k1")).toMatchObject({
			filePath: STORED,
			originalSha256: sha(EPUB),
			wordPosition: 2_250,
		});
		expect(new Uint8Array(await readOriginalFile(STORED))).toEqual(new Uint8Array(EPUB));
	});

	it("leaves no file and the book without one when the bytes are not the named file", async () => {
		await seed("k2", { positionUnit: "page", wordPosition: 2_250 });
		const other = new Uint8Array([9, 9, 9, 9, 9, 9, 9]);
		expect(await saveClaimedOriginal("k2", claimed(other), "epub")).toBeNull();
		expect(await getBook("k2")).toMatchObject({ filePath: null, wordPosition: 2_250 });
		expect([...disk.keys()]).toEqual([]);
	});

	it("keeps a file already stored under the name when a claim with another size fails", async () => {
		await seed("k4");
		expect(await saveOriginalFile("k4", { bytes: EPUB, extension: "epub" })).toBe(STORED);
		await seed("k5");
		const lying = { ...claimed(new Uint8Array([1, 2, 3, 4, 5])), sha256: sha(EPUB) };
		expect(await saveClaimedOriginal("k5", lying, "epub")).toBeNull();
		expect(new Uint8Array(await readOriginalFile(STORED))).toEqual(new Uint8Array(EPUB));
		expect((await getBook("k4"))?.filePath).toBe(STORED);
	});

	it("replaces a damaged file under the name once the claimed bytes prove it", async () => {
		await seed("k6");
		disk.set(STORED, { bytes: new Uint8Array([1, 2]), mtime: 1 });
		expect(await saveClaimedOriginal("k6", claimed(new Uint8Array(EPUB)), "epub")).toBe(STORED);
		expect(new Uint8Array(await readOriginalFile(STORED))).toEqual(new Uint8Array(EPUB));
	});

	it("leaves no file when the pieces stop partway", async () => {
		await seed("k3");
		const broken = {
			...claimed(new Uint8Array(EPUB)),
			chunks: async function* () {
				yield new Uint8Array(EPUB).subarray(0, 3);
				throw new Error("Damaged zip entry");
			},
		};
		expect(await saveClaimedOriginal("k3", broken, "epub")).toBeNull();
		expect((await getBook("k3"))?.filePath).toBeNull();
		expect([...disk.keys()]).toEqual([]);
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

/** Bytes that differ at every offset, so a misplaced block changes the hash. */
const patterned = (size: number) => new Uint8Array(size).map((_, k) => (k * 31 + 7) % 251);
const BLOCK = 256 * 1024;

describe("fingerprints", () => {
	it("hash chunk by chunk to the whole-buffer hash, across block boundaries", async () => {
		const bytes = patterned(2 * BLOCK + 3);
		for (const cut of [1, BLOCK - 1, BLOCK, BLOCK + 1, 2 * BLOCK + 3]) {
			const hasher = createSha256();
			for (let at = 0; at < bytes.length; at += cut) hasher.update(bytes.subarray(at, at + cut));
			expect(hasher.hex(), `chunks of ${cut}`).toBe(sha(bytes.buffer));
		}
		const ranged = await sha256OfRanges(bytes.length, async (offset, length) =>
			bytes.slice(offset, offset + length),
		);
		expect(ranged).toBe(sha(bytes.buffer));
		expect(await sha256OfRanges(0, async () => new Uint8Array())).toBe(sha(new ArrayBuffer(0)));
	});

	it("hash a legacy file in range reads, never by reading it whole", async () => {
		const bytes = patterned(2 * BLOCK + 3);
		await seed("f1", { filePath: "books/f1.pdf" });
		disk.set("books/f1.pdf", { bytes, mtime: 1 });
		expect(await moveLegacyOriginals()).toEqual({ moved: 1, failed: 0 });
		expect((await getBook("f1"))?.originalSha256).toBe(sha(bytes.buffer));
		expect(served).toMatchObject({ ranges: 3, whole: 0 });
	});

	it("keep the complete legacy copy over a damaged entry under the same hash", async () => {
		await seed("f6", { filePath: "books/f6.epub" });
		disk.set("books/f6.epub", { bytes: new Uint8Array(EPUB), mtime: 1 });
		disk.set(STORED, { bytes: new Uint8Array(EPUB).slice(0, 2), mtime: 1 });
		expect(await moveLegacyOriginals()).toEqual({ moved: 1, failed: 0 });
		expect((await getBook("f6"))?.filePath).toBe(STORED);
		expect(new Uint8Array(await readOriginalFile(STORED))).toEqual(new Uint8Array(EPUB));
	});

	it("resume on the next start after the app stops in the middle of a file", async () => {
		const bytes = patterned(2 * BLOCK + 3);
		await seed("f2", { filePath: "books/f2.pdf" });
		disk.set("books/f2.pdf", { bytes, mtime: 1 });
		served.failRangeAt = 2;
		expect(await moveLegacyOriginals()).toEqual({ moved: 0, failed: 1 });
		expect(await getBook("f2")).toMatchObject({ filePath: "books/f2.pdf", originalSha256: null });
		expect([...disk.keys()]).toEqual(["books/f2.pdf"]);

		served.failRangeAt = Number.POSITIVE_INFINITY;
		expect(await moveLegacyOriginals()).toEqual({ moved: 1, failed: 0 });
		expect(await getBook("f2")).toMatchObject({
			filePath: `originals/${sha(bytes.buffer)}.pdf`,
			originalSha256: sha(bytes.buffer),
		});
	});

	it("fill a stored original's empty fingerprint once, and not a damaged file's", async () => {
		const bytes = patterned(BLOCK + 9);
		const name = `${sha(bytes.buffer)}.pdf`;
		await seed("f3", { filePath: `originals/${name}` });
		await seed("f4", { filePath: `originals/${"0".repeat(64)}.pdf` });
		disk.set(`originals/${name}`, { bytes, mtime: 1 });
		disk.set(`originals/${"0".repeat(64)}.pdf`, { bytes: new Uint8Array(4), mtime: 1 });
		expect(await fillMissingFingerprints()).toBe(1);
		expect((await getBook("f3"))?.originalSha256).toBe(sha(bytes.buffer));
		expect((await getBook("f3"))?.updatedAt, "a device-local fill, not an edit").toBe(1);
		expect((await getBook("f4"))?.originalSha256).toBeNull();
		expect(await fillMissingFingerprints()).toBe(0);
	});

	it("fill on the web from OPFS slices", async () => {
		isNative = false;
		const bytes = patterned(BLOCK + 1);
		const name = `${sha(bytes.buffer)}.pdf`;
		await webBackend.write(name, bytes.slice().buffer);
		await seed("f5", { filePath: `originals/${name}` });
		expect(await fillMissingFingerprints()).toBe(1);
		expect((await getBook("f5"))?.originalSha256).toBe(sha(bytes.buffer));
	});
});

describe("a write that does not finish", () => {
	it("never names a file whose bytes do not match the expected hash", async () => {
		const name = `${sha(EPUB)}.epub`;
		await expect(
			writeOriginal(nativeBackend, name, [new Uint8Array([1, 2, 3])], sha(EPUB)),
		).rejects.toThrow("ORIGINAL_HASH_MISMATCH");
		expect([...disk.keys()]).toEqual([]);
	});

	it("after a kill leaves only its part file, which the sweep keeps for a day", async () => {
		const writer = await nativeBackend.begin();
		await writer.append(patterned(3 * 1024 * 1024 + 1));
		const [part] = [...disk.keys()];
		expect(part).toMatch(/^originals\/.*\.part$/);
		const now = (disk.get(part)?.mtime ?? 0) + 60 * 60 * 1000;
		expect(await sweepOriginals(undefined, now)).toBe(0);
		expect(await sweepOriginals(undefined, now + 24 * 60 * 60 * 1000)).toBe(1);
		expect([...disk.keys()]).toEqual([]);
	});

	it("replaces a file of the wrong size under the hash name on the next save", async () => {
		await seed("s1");
		disk.set(STORED, { bytes: new Uint8Array(EPUB).slice(0, 3), mtime: 1 });
		expect(await saveOriginalFile("s1", { bytes: EPUB, extension: "epub" })).toBe(STORED);
		expect(new Uint8Array(await readOriginalFile(STORED))).toEqual(new Uint8Array(EPUB));
	});

	it("on the web replaces a file of the wrong size too", async () => {
		isNative = false;
		await seed("s2");
		await webBackend.write(nameOf(STORED), new Uint8Array(EPUB).slice(0, 2).buffer);
		expect(await saveOriginalFile("s2", { bytes: EPUB, extension: "epub" })).toBe(STORED);
		expect(new Uint8Array(await readOriginalFile(STORED))).toEqual(new Uint8Array(EPUB));
	});
});

describe("the sweep and files in use", () => {
	const old = Date.now() - 60 * 60 * 1000;

	it("spares the original of an open book until it is closed", async () => {
		disk.set("originals/ddd.pdf", { bytes: new Uint8Array(1), mtime: old });
		const close = holdOriginal("originals/ddd.pdf");
		expect(await sweepOriginals()).toBe(0);
		close();
		expect(await sweepOriginals()).toBe(1);
	});

	it("spares a file an import takes while the sweep waits for it", async () => {
		disk.set("originals/eee.pdf", { bytes: new Uint8Array(1), mtime: old });
		let letGo!: () => void;
		const importing = serialized("eee.pdf", async () => {
			await new Promise<void>((resolve) => {
				letGo = resolve;
			});
			holdOriginal("originals/eee.pdf");
			await seed("i1", { filePath: "originals/eee.pdf" });
		});
		const sweeping = sweepOriginals();
		await vi.waitFor(() => expect(fs.readdir).toHaveBeenCalled());
		await new Promise((resolve) => setTimeout(resolve, 0));
		letGo();
		await importing;
		expect(await sweeping).toBe(0);
		expect(disk.has("originals/eee.pdf")).toBe(true);
	});
});

describe("reading a stored original by ranges", () => {
	const BOOK = Uint8Array.from({ length: 1000 }, (_, i) => i % 256);
	const store = () => disk.set("originals/abc.pdf", { bytes: BOOK, mtime: 1 });

	it("on Android reads exactly the range asked for, its size looked up once", async () => {
		store();
		const file = await nativeBackend.open("abc.pdf");
		expect(file.size).toBe(1000);
		expect(await file.read(990, 10)).toEqual(BOOK.slice(990));
		expect(await file.read(10, 5)).toEqual(BOOK.slice(10, 15));
		expect(fs.getUri).toHaveBeenCalledTimes(1);
		expect(served.whole).toBe(0);
	});

	it("on Android stops at the length even when the server sends on", async () => {
		store();
		served.overrun = true;
		const file = await nativeBackend.open("abc.pdf");
		expect(await file.read(0, 4)).toEqual(BOOK.slice(0, 4));
	});

	it.each([
		["another place", { shiftStart: 1 }],
		["another file size", { shiftTotal: 1 }],
	])("on Android refuses an answer naming %s", async (_, wrong) => {
		store();
		const file = await nativeBackend.open("abc.pdf");
		Object.assign(served, wrong);
		await expect(file.read(100, 10)).rejects.toThrow("FILE_READ_FAILED");
	});

	it("on the web reads slices of the stored file and refuses a short one", async () => {
		isNative = false;
		await writeOriginal(webBackend, "abc.pdf", [BOOK], sha(BOOK.buffer));
		const file = await webBackend.open("abc.pdf");
		expect(await file.read(500, 3)).toEqual(BOOK.slice(500, 503));
		await expect(file.read(999, 2)).rejects.toThrow("FILE_READ_FAILED");
	});

	it("reads a pre-3.0 Android path in place, and refuses a web path outside the store", async () => {
		disk.set("books/b1.pdf", { bytes: BOOK, mtime: 1 });
		const legacy = await openOriginal("books/b1.pdf");
		expect(await legacy.read(1, 2)).toEqual(BOOK.slice(1, 3));
		isNative = false;
		await expect(openOriginal("books/b1.pdf")).rejects.toThrow("FILE_READ_FAILED");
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

describe("a page file copied in before its parse", () => {
	const MB = 1024 * 1024;
	const PDF = Uint8Array.from({ length: 300_000 }, (_, i) => (i * 7) % 256);
	const PDF_PATH = `originals/${sha(PDF.buffer)}.pdf`;
	const blobOf = (bytes: Uint8Array) => new Blob([bytes.slice()]);

	/** A picked file as the picker hands it over, past the text limit unless told otherwise. */
	const picked = (overrides: Partial<Parameters<typeof parsePickedFile>[0]> = {}) => ({
		name: "big.pdf",
		size: 200 * MB,
		readWhole: vi.fn(async () => PDF.slice().buffer),
		copyInto: vi.fn((backend, options) =>
			isNative
				? copyNative("picked/big.pdf", backend, options)
				: copyWeb(blobOf(PDF), backend, options),
		),
		...overrides,
	});

	it("on the web streams the file in with the hash of the whole file, under its hash name", async () => {
		isNative = false;
		const part = await copyWeb(blobOf(PDF), webBackend);
		expect(part.sha256).toBe(sha(PDF.buffer));
		const kept = await adoptPart(part, "pdf", webBackend);
		kept.done();
		expect(kept.filePath).toBe(PDF_PATH);
		expect(new Uint8Array(await webBackend.read(nameOf(PDF_PATH)))).toEqual(PDF);
		expect((await webBackend.list()).map((f) => f.name)).toEqual([nameOf(PDF_PATH)]);
	});

	it("on Android copies natively and keeps one file when the same PDF comes twice", async () => {
		disk.set("picked/big.pdf", { bytes: PDF, mtime: 1 });
		for (let i = 0; i < 2; i++) {
			const kept = await adoptPart(
				await copyNative("picked/big.pdf", nativeBackend),
				"pdf",
				nativeBackend,
			);
			kept.done();
		}
		expect([...disk.keys()].sort()).toEqual([PDF_PATH, "picked/big.pdf"].sort());
		expect(disk.get(PDF_PATH)?.bytes).toEqual(PDF);
	});

	it("says the disk is full when the copy runs out of space, not that the file can't be read", async () => {
		originalImport.copy.mockRejectedValueOnce(new Error("STORAGE_FULL"));
		await expect(copyNative("picked/big.pdf", nativeBackend)).rejects.toThrow("STORAGE_FULL");
		isNative = false;
		const writer = await webBackend.begin();
		const full = vi.spyOn(webBackend, "begin").mockResolvedValueOnce({
			...writer,
			append: async () => {
				throw new DOMException("full", "QuotaExceededError");
			},
		});
		await expect(copyWeb(blobOf(PDF), webBackend)).rejects.toThrow("STORAGE_FULL");
		full.mockRestore();
		await writer.abort();
	});

	it("stops a copy that runs past the import limit and says the file is too large", async () => {
		originalImport.copy.mockRejectedValueOnce(new Error("FILE_TOO_LARGE"));
		await expect(copyNative("picked/big.pdf", nativeBackend)).rejects.toThrow("FILE_TOO_LARGE");
		expect(originalImport.copy).toHaveBeenLastCalledWith(
			expect.objectContaining({ maxBytes: COPY_MAX_BYTES }),
		);
		isNative = false;
		const writer = await webBackend.begin();
		const aborted = vi.fn(async () => {});
		const sink = vi
			.spyOn(webBackend, "begin")
			.mockResolvedValueOnce({ ...writer, append: async () => {}, abort: aborted });
		const chunk = new Uint8Array(64 * MB);
		hashing.skip = true;
		let pulls = 0;
		const endless = {
			stream: () =>
				new ReadableStream<Uint8Array>({
					pull(c) {
						pulls++;
						c.enqueue(chunk);
					},
				}),
		} as unknown as Blob;
		await expect(copyWeb(endless, webBackend)).rejects.toThrow("FILE_TOO_LARGE");
		// The chunk that crosses the cap, and one the stream pulled ahead.
		expect(pulls * chunk.byteLength).toBeLessThanOrEqual(COPY_MAX_BYTES + 2 * chunk.byteLength);
		expect(aborted).toHaveBeenCalled();
		sink.mockRestore();
		hashing.skip = false;
		await writer.abort();
	});

	it("starts no copy when the import is cancelled while the copy is set up", async () => {
		const controller = new AbortController();
		const before = originalImport.copies;
		originalImport.addListener.mockImplementationOnce(async () => {
			controller.abort();
			return { remove: async () => {} };
		});
		await expect(
			copyNative("picked/big.pdf", nativeBackend, { signal: controller.signal }),
		).rejects.toThrow("CANCELLED");
		expect(originalImport.copies).toBe(before);
	});

	it("on the web keeps nothing of a copy cancelled halfway", async () => {
		isNative = false;
		const controller = new AbortController();
		let pulls = 0;
		const slow = {
			stream: () =>
				new ReadableStream<Uint8Array>({
					pull(c) {
						if (++pulls === 2) controller.abort();
						c.enqueue(PDF.slice(0, 1000));
					},
				}),
		} as unknown as Blob;
		await expect(copyWeb(slow, webBackend, { signal: controller.signal })).rejects.toThrow(
			"CANCELLED",
		);
		expect(await webBackend.list()).toEqual([]);
	});

	it("parses from the stored file by ranges and records it on the inserted row", async () => {
		const file = picked();
		disk.set("picked/big.pdf", { bytes: PDF, mtime: 1 });
		const staged = await parsePickedFile(file);
		expect(file.readWhole).not.toHaveBeenCalled();
		expect(parseMock.mock.calls[0][0]).toMatchObject({ kind: "range", fileName: "big.pdf" });
		expect(parseMock.mock.calls[0][0].source.size).toBe(PDF.length);
		expect(staged.stored).toEqual({ filePath: PDF_PATH, sha256: sha(PDF.buffer), format: "pdf" });

		const book = await commitBook(staged.payload, staged.extras, undefined, {
			stored: staged.stored,
		});
		staged.cleanup?.();
		expect(await getBook(book.id)).toMatchObject({
			filePath: PDF_PATH,
			originalSha256: sha(PDF.buffer),
			originalFormat: "pdf",
		});
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(disk.has(PDF_PATH)).toBe(true);
	});

	it("drops the stored file when the import is discarded before it is written", async () => {
		disk.set("picked/big.pdf", { bytes: PDF, mtime: 1 });
		const staged = await parsePickedFile(picked());
		staged.cleanup?.();
		await vi.waitFor(() => expect(disk.has(PDF_PATH)).toBe(false));
	});

	it("answers a cancel during the parse at once and keeps nothing once the parse ends", async () => {
		disk.set("picked/big.pdf", { bytes: PDF, mtime: 1 });
		let finishParse!: () => void;
		parseMock.mockImplementationOnce(async () => {
			await new Promise<void>((resolve) => {
				finishParse = resolve;
			});
			return { payload: { title: "Big", content: "x", fileFormat: "pdf" }, extras: {} };
		});
		const controller = new AbortController();
		const importing = parsePickedFile(picked(), { signal: controller.signal });
		await vi.waitFor(() => expect(parseMock).toHaveBeenCalled());
		controller.abort();
		await expect(importing).rejects.toThrow("CANCELLED");
		finishParse();
		await vi.waitFor(() => expect(disk.has(PDF_PATH)).toBe(false));
	});

	it.each([
		["a PDF over the page-file cap", { size: 501 * MB }, "PDF_TOO_LARGE"],
		["another format over the text limit", { name: "big.epub", size: 101 * MB }, "FILE_TOO_LARGE"],
	])("refuses %s before reading it", (_, overrides, code) => {
		const file = picked(overrides);
		expect(() => parsePickedFile(file)).toThrow(code);
		expect(file.copyInto).not.toHaveBeenCalled();
		expect(file.readWhole).not.toHaveBeenCalled();
	});

	it("refuses a PDF the device has no room for before copying a byte", async () => {
		originalImport.free = 100 * MB;
		const file = picked();
		await expect(parsePickedFile(file)).rejects.toThrow("STORAGE_FULL");
		expect(file.copyInto).not.toHaveBeenCalled();
	});

	it("refuses a page file where the browser has no storage for it", async () => {
		isNative = false;
		const storage = navigator.storage as { getDirectory?: unknown };
		const getDirectory = storage.getDirectory;
		storage.getDirectory = undefined;
		try {
			const file = picked();
			await expect(parsePickedFile(file)).rejects.toThrow("PAGE_FILES_UNSUPPORTED");
			expect(file.copyInto).not.toHaveBeenCalled();
		} finally {
			storage.getDirectory = getDirectory;
		}
	});

	it("still imports when the browser refuses persistent storage, flagged for a warning", async () => {
		isNative = false;
		const storage = navigator.storage as { persist?: unknown; persisted?: unknown };
		storage.persisted = async () => false;
		storage.persist = async () => false;
		try {
			const staged = await parsePickedFile(picked());
			expect(staged.mayBeCleared).toBe(true);
			expect(staged.stored?.filePath).toBe(PDF_PATH);
			staged.cleanup?.();
		} finally {
			storage.persisted = undefined;
			storage.persist = undefined;
		}
	});

	it("reads a file under the text limit whole, as before", async () => {
		const file = picked({ name: "small.pdf", size: 100 * MB, mimeType: "application/pdf" });
		const staged = await parsePickedFile(file);
		expect(file.copyInto).not.toHaveBeenCalled();
		expect(parseMock.mock.calls[0][0]).toMatchObject({
			kind: "bytes",
			fileName: "small.pdf",
			mimeType: "application/pdf",
		});
		expect(staged.stored).toBeUndefined();
	});
});

describe("a CBR converted to a CBZ at import", () => {
	const CBR = new Uint8Array([82, 97, 114, 33, 26, 7, 1, 0, 9, 8, 7]);
	const CBZ = new Uint8Array([80, 75, 3, 4, ...CBR]);
	const CBZ_PATH = `originals/${sha(CBZ.buffer)}.cbz`;

	const pickedCbr = (overrides: Partial<Parameters<typeof parsePickedFile>[0]> = {}) => ({
		name: "Saga 01.cbr",
		size: CBR.length,
		readWhole: vi.fn(async () => CBR.slice().buffer),
		copyInto: vi.fn(async () => {
			throw new Error("a CBR is never copied as it is");
		}),
		convertCbr: vi.fn((backend, options) => convertCbrNative("picked/saga.cbr", backend, options)),
		...overrides,
	});

	beforeEach(() => {
		disk.set("picked/saga.cbr", { bytes: CBR, mtime: 1 });
		originalImport.convertCbr.mockClear();
		originalImport.cancel.mockClear();
		parseMock.mockImplementation(async (input: { kind: string }) => ({
			payload: { title: "Saga", content: "", fileFormat: "cbz" },
			extras: {},
			input,
		}));
	});

	const originals = () => [...disk.keys()].filter((path) => path.startsWith("originals/"));

	it("on Android parses the CBZ it became, even a small one, and records the .cbr's hash as the source", async () => {
		const file = pickedCbr();
		const staged = await parsePickedFile(file);
		expect(file.readWhole).not.toHaveBeenCalled();
		expect(parseMock.mock.calls[0][0]).toMatchObject({
			kind: "range",
			fileName: "Saga 01.cbz",
			mimeType: "application/vnd.comicbook+zip",
		});
		expect(staged.stored).toEqual({
			filePath: CBZ_PATH,
			sha256: sha(CBZ.buffer),
			format: "cbz",
			sourceSha256: sha(CBR.buffer),
		});
		expect(originalImport.convertCbr).toHaveBeenCalledWith(
			expect.objectContaining({
				from: "picked/saga.cbr",
				maxBytes: PAGE_FILE_CAPS.cbz,
				limits: {
					entries: ZIP_LIMITS.entries,
					entryBytes: ZIP_LIMITS.entryBytes,
					totalBytes: PAGE_FILE_CAPS.cbz,
					ratio: ZIP_LIMITS.ratio,
				},
			}),
		);

		const book = await commitBook(staged.payload, staged.extras, undefined, {
			stored: staged.stored,
		});
		staged.cleanup?.();
		expect(await getBook(book.id)).toMatchObject({
			filePath: CBZ_PATH,
			originalFormat: "cbz",
			originalSha256: sha(CBZ.buffer),
			sourceSha256: sha(CBR.buffer),
		});
		expect(originals()).toEqual([CBZ_PATH]);
	});

	it("reports the conversion's progress", async () => {
		let emit!: (event: { id: string; bytes: number }) => void;
		originalImport.addListener.mockImplementationOnce(async (_event, cb) => {
			emit = cb;
			return { remove: async () => {} };
		});
		originalImport.convertCbr.mockImplementationOnce(async ({ to, id }) => {
			emit({ id, bytes: 4 });
			emit({ id: "another import", bytes: 9 });
			disk.set(to, { bytes: CBZ, mtime: 1 });
			return { sha256: sha(CBZ.buffer), sourceSha256: sha(CBR.buffer), size: CBZ.length };
		});
		const onBytes = vi.fn();
		const part = await convertCbrNative("picked/saga.cbr", nativeBackend, { onBytes });
		expect(onBytes.mock.calls).toEqual([[4]]);
		await part.discard();
	});

	it.each([
		"COMIC_ENCRYPTED",
		"CBR_MULTIVOLUME",
		"COMIC_DAMAGED",
		"COMIC_UNSUPPORTED",
		"COMIC_NO_PAGES",
		"COMIC_TOO_LARGE",
		"IMPORT_TOO_LARGE",
		"STORAGE_FULL",
	])("passes on the refusal %s and keeps nothing", async (code) => {
		originalImport.convertCbr.mockRejectedValueOnce(new Error(code));
		await expect(parsePickedFile(pickedCbr())).rejects.toThrow(code);
		expect(parseMock).not.toHaveBeenCalled();
		expect(originals()).toEqual([]);
	});

	it("calls any other native failure a file it couldn't read", async () => {
		originalImport.convertCbr.mockRejectedValueOnce(new Error("java.lang.OutOfMemoryError"));
		await expect(parsePickedFile(pickedCbr())).rejects.toThrow("FILE_READ_FAILED");
	});

	it("cancels the native conversion and keeps nothing when the import is cancelled", async () => {
		const controller = new AbortController();
		let convertId = "";
		originalImport.convertCbr.mockImplementationOnce(async ({ to, id }) => {
			convertId = id;
			disk.set(to, { bytes: CBZ.slice(0, 2), mtime: 1 });
			controller.abort();
			throw new Error("CANCELLED");
		});
		await expect(parsePickedFile(pickedCbr(), { signal: controller.signal })).rejects.toThrow(
			"CANCELLED",
		);
		expect(originalImport.cancel).toHaveBeenCalledWith({ id: convertId });
		expect(parseMock).not.toHaveBeenCalled();
		expect(originals()).toEqual([]);
	});

	it("keeps nothing when a cancelled conversion still finishes or fails with a part left", async () => {
		const controller = new AbortController();
		originalImport.convertCbr.mockImplementationOnce(async ({ to }) => {
			disk.set(to, { bytes: CBZ, mtime: 1 });
			controller.abort();
			return { sha256: sha(CBZ.buffer), sourceSha256: sha(CBR.buffer), size: CBZ.length };
		});
		await expect(parsePickedFile(pickedCbr(), { signal: controller.signal })).rejects.toThrow(
			"CANCELLED",
		);
		originalImport.convertCbr.mockImplementationOnce(async ({ to }) => {
			disk.set(to, { bytes: CBZ.slice(0, 2), mtime: 1 });
			throw new Error("COMIC_DAMAGED");
		});
		await expect(parsePickedFile(pickedCbr())).rejects.toThrow("COMIC_DAMAGED");
		expect(originals()).toEqual([]);
	});

	it("on the web says CBR is Android-only, and refuses one past the CBZ cap, before reading it", () => {
		const web = pickedCbr({ convertCbr: undefined });
		expect(() => parsePickedFile(web)).toThrow("CBR_UNSUPPORTED");
		const big = pickedCbr({ size: PAGE_FILE_CAPS.cbz + 1 });
		expect(() => parsePickedFile(big)).toThrow("COMIC_TOO_LARGE");
		expect(web.readWhole).not.toHaveBeenCalled();
		expect(big.readWhole).not.toHaveBeenCalled();
		expect(big.convertCbr).not.toHaveBeenCalled();
	});

	it("takes a CBR by its MIME type when the name has no extension", async () => {
		const staged = await parsePickedFile(
			pickedCbr({ name: "Saga", mimeType: "application/vnd.comicbook-rar" }),
		);
		expect(staged.stored?.sourceSha256).toBe(sha(CBR.buffer));
		staged.cleanup?.();
	});
});
