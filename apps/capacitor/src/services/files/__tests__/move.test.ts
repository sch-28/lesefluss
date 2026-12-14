import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeBook } from "../../../test/book-fixture";
import type { WriteBody } from "../../connectors/connector-write";
import type { StorageFile, StorageSource } from "../../connectors/storage-source";
import type { Book } from "../../db/schema";
import { fileNameFor, MOVE_PART_BYTES, type MoveDeps, moveToConnection } from "../move";

const SHA = "a".repeat(64);
const OTHER = "b".repeat(64);

const state = vi.hoisted(() => ({
	book: null as Book | null,
	objects: new Map<string, { size: number; sha256: string }>(),
	removals: [] as unknown[],
}));

vi.mock("../../db/queries/books", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../db/queries/books")>()),
	getBook: async () => state.book,
}));
vi.mock("../../connectors/remote-file", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../connectors/remote-file")>()),
	fingerprintRemoteFile: async (_source: StorageSource, file: StorageFile) => {
		const object = state.objects.get(file.key);
		if (!object) throw new Error("SOURCE_NOT_FOUND");
		return { sha256: object.sha256, total: object.size, format: null };
	},
}));
vi.mock("../pending-removals", () => ({
	addPendingRemoval: (entry: unknown) => state.removals.push(entry),
}));

const source = {
	kind: "s3",
	root: "books/",
	fileAt: (key: string, name: string): StorageFile => ({
		kind: "file",
		key,
		name,
		size: null,
		sourcePath: key,
		href: key,
	}),
	folderPath: (location: string) =>
		location.startsWith("books/") && !location.split("/").includes("..") ? location : null,
	sizeOf: async (file: StorageFile) => {
		const object = state.objects.get(file.key);
		if (!object) throw new Error("SOURCE_NOT_FOUND");
		return object.size;
	},
} as unknown as StorageSource;

type Call = { op: Record<string, unknown>; body: WriteBody };

function deps(size: number, writtenSha = SHA, over: Partial<MoveDeps> = {}) {
	const calls: Call[] = [];
	const rePointed: string[] = [];
	const result: MoveDeps & { calls: Call[]; rePointed: string[] } = {
		calls,
		rePointed,
		openDeviceFile: async () => ({
			size,
			part: async (offset, length) => ({ nativeFile: { path: "/f", offset, length } }),
		}),
		source: async () => source,
		write: async (_id, op, body) => {
			calls.push({ op: op as Record<string, unknown>, body });
			const o = op as { op: string; key: string; size?: number };
			if (o.op === "putObject") state.objects.set(o.key, { size, sha256: writtenSha });
			if (o.op === "completeMultipartUpload")
				state.objects.set(o.key, { size, sha256: writtenSha });
			if (o.op === "deleteObject") state.objects.delete(o.key);
			if (o.op === "createMultipartUpload")
				return { status: 200, etag: null, body: "<UploadId>up1</UploadId>" };
			return { status: 200, etag: '"e"', body: "" };
		},
		rePoint: async (_bookId, _connectionId, key) => {
			rePointed.push(key);
		},
		pushSync: async () => {},
		...over,
	};
	return result;
}

const opts = { keepDeviceCopy: true };

beforeEach(() => {
	state.objects.clear();
	state.removals = [];
	state.book = makeBook({
		id: "b1",
		title: "Saga: One",
		positionUnit: "page",
		filePath: "originals/x.cbz",
		originalFormat: "cbz",
		sourceSha256: SHA,
	});
});

describe("moving a book's file into the user's storage", () => {
	it("writes, checks the fingerprint, then re-points and lists the old copies", async () => {
		const d = deps(1000);
		await expect(moveToConnection("b1", "c1", { keepDeviceCopy: false }, d)).resolves.toBe("moved");
		expect(d.calls.map((c) => c.op.op)).toEqual(["putObject"]);
		expect(d.rePointed).toEqual(["books/Saga One.cbz"]);
		expect(state.removals).toEqual([
			{ bookId: "b1", connectionId: "c1", sha256: SHA, device: true },
		]);
	});

	it("moves a text book's original like a page book's file (LESE-397.6)", async () => {
		state.book = makeBook({
			...state.book,
			title: "Gatsby",
			positionUnit: "word",
			fileFormat: "epub",
			filePath: "originals/x.epub",
			originalFormat: "epub",
		});
		const d = deps(1000);
		await expect(moveToConnection("b1", "c1", { keepDeviceCopy: true }, d)).resolves.toBe("moved");
		expect(d.rePointed).toEqual(["books/Gatsby.epub"]);
	});

	it("stores into the folder the default place names (LESE-397.5)", async () => {
		const d = deps(1000);
		await moveToConnection("b1", "c1", { keepDeviceCopy: true, folder: "books/comics/" }, d);
		expect(d.rePointed).toEqual(["books/comics/Saga One.cbz"]);
	});

	it("stores at the connection's top when the folder is no longer inside it", async () => {
		for (const folder of ["other/", "books/../x/", "books/no-slash"]) {
			const d = deps(1000);
			state.objects.clear();
			await moveToConnection("b1", "c1", { keepDeviceCopy: true, folder }, d);
			expect(d.rePointed).toEqual(["books/Saga One.cbz"]);
		}
	});

	it("lists the old connection's file too, when the user asked to remove it", async () => {
		const oldFile = { connectionId: "c0", key: "old/Saga One.cbz" };
		await moveToConnection("b1", "c1", { keepDeviceCopy: true, oldFile }, deps(1000));
		expect(state.removals).toEqual([
			{ bookId: "b1", connectionId: "c1", sha256: SHA, device: false, oldFile },
		]);
	});

	it("reuses a same-named file with the book's fingerprint without writing", async () => {
		state.objects.set("books/Saga One.cbz", { size: 1000, sha256: SHA });
		const d = deps(1000);
		await moveToConnection("b1", "c1", opts, d);
		expect(d.calls).toEqual([]);
		expect(d.rePointed).toEqual(["books/Saga One.cbz"]);
	});

	it("never writes over a different file of the same name: it takes ' (2)'", async () => {
		state.objects.set("books/Saga One.cbz", { size: 1000, sha256: OTHER });
		state.objects.set("books/Saga One (2).cbz", { size: 7, sha256: OTHER });
		const d = deps(1000);
		await moveToConnection("b1", "c1", opts, d);
		expect(d.calls.map((c) => c.op.key)).toEqual(["books/Saga One (3).cbz"]);
		expect(state.objects.get("books/Saga One.cbz")?.sha256).toBe(OTHER);
		expect(d.rePointed).toEqual(["books/Saga One (3).cbz"]);
	});

	it("removes a written file that does not match and leaves the book where it was", async () => {
		const d = deps(1000, OTHER);
		await expect(moveToConnection("b1", "c1", opts, d)).rejects.toThrow("MOVE_MISMATCH");
		expect(d.calls.map((c) => c.op.op)).toEqual(["putObject", "deleteObject"]);
		expect(state.objects.size).toBe(0);
		expect(d.rePointed).toEqual([]);
		expect(state.removals).toEqual([]);
	});

	it("leaves the book where it was when the storage refuses the write", async () => {
		const d = deps(1000, SHA, {
			write: async () => ({ status: 403, etag: null, body: "<Code>AccessDenied</Code>" }),
		});
		await expect(moveToConnection("b1", "c1", opts, d)).rejects.toThrow("MOVE_REFUSED");
		expect(d.rePointed).toEqual([]);
		expect(state.removals).toEqual([]);
	});

	it("aborts a multipart upload cut off midway, and re-points nothing", async () => {
		const controller = new AbortController();
		const d = deps(MOVE_PART_BYTES * 2 + 5);
		const write = d.write;
		d.write = async (id, op, body) => {
			const answer = await write(id, op, body);
			if ((op as { op: string }).op === "uploadPart") controller.abort();
			return answer;
		};
		await expect(
			moveToConnection("b1", "c1", { ...opts, signal: controller.signal }, d),
		).rejects.toThrow("CANCELLED");
		expect(d.calls.map((c) => c.op.op)).toEqual([
			"createMultipartUpload",
			"uploadPart",
			"abortMultipartUpload",
		]);
		expect(d.rePointed).toEqual([]);
	});

	it("sends a big file in parts and completes it with every part's etag", async () => {
		const d = deps(MOVE_PART_BYTES * 2 + 5);
		await moveToConnection("b1", "c1", opts, d);
		expect(d.calls.map((c) => c.op.op)).toEqual([
			"createMultipartUpload",
			"uploadPart",
			"uploadPart",
			"uploadPart",
			"completeMultipartUpload",
		]);
		expect(d.calls[3].body).toEqual({
			nativeFile: { path: "/f", offset: MOVE_PART_BYTES * 2, length: 5 },
		});
		expect(d.rePointed).toHaveLength(1);
	});

	it("still counts as moved when the push after it fails: the next sync carries it", async () => {
		const d = deps(1000, SHA, { pushSync: async () => Promise.reject(new Error("offline")) });
		await expect(moveToConnection("b1", "c1", opts, d)).resolves.toBe("moved");
	});

	it("refuses a copy, a pasted text and a book without its file here", async () => {
		state.book = makeBook({ ...state.book, isCopy: true });
		await expect(moveToConnection("b1", "c1", opts, deps(1))).rejects.toThrow("MOVE_GONE");
		state.book = makeBook({
			...state.book,
			isCopy: false,
			positionUnit: "word",
			originalFormat: null,
		});
		await expect(moveToConnection("b1", "c1", opts, deps(1))).rejects.toThrow("MOVE_GONE");
		state.book = makeBook({ ...state.book, positionUnit: "page", filePath: null });
		await expect(moveToConnection("b1", "c1", opts, deps(1))).rejects.toThrow("MOVE_NO_FILE");
	});
});

describe("file names", () => {
	it("strips what a bucket or a desktop folder refuses, and numbers a clash", () => {
		expect(fileNameFor('a/b\\c:d*e?"f<g>h|', "pdf")).toBe("a b c d e f g h.pdf");
		expect(fileNameFor("...hidden", "cbz")).toBe("hidden.cbz");
		expect(fileNameFor("  ", "cbz", 2)).toBe("Book (2).cbz");
		expect(fileNameFor("x".repeat(300), "pdf")).toHaveLength(124);
	});
});
