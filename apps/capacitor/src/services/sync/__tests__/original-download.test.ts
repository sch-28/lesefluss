// @vitest-environment node
import { createHash } from "node:crypto";
import { wordPos } from "@lesefluss/core";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeBook } from "../../../test/book-fixture";
import { createTestDb } from "../../db/__tests__/test-db";
import { type Book, books } from "../../db/schema";
import type { OriginalsBackend } from "../../originals/paths";

const { db, close } = createTestDb();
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
const invalidated = vi.hoisted(() => [] as unknown[]);
vi.mock("../../query-client", () => ({
	queryClient: { invalidateQueries: async (filter: unknown) => void invalidated.push(filter) },
}));
vi.mock("../auth-client", () => ({ SYNC_URL: "https://sync.test" }));

const net = vi.hoisted(() => ({ online: true }));
vi.mock("../original-upload", () => ({ isOnline: async () => net.online }));

const space = vi.hoisted(() => ({ free: null as number | null }));
vi.mock("../../originals/stream", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../originals/stream")>()),
	freeBytes: async () => space.free,
}));

/** The device's originals store in memory: committed files by name, open `.part` writes by id. */
const store = vi.hoisted(() => ({
	files: new Map<string, Uint8Array>(),
	parts: new Map<number, Uint8Array>(),
	nextPart: 0,
	failAppendAt: Number.POSITIVE_INFINITY,
	appends: 0,
}));
const backend = vi.hoisted(
	(): Partial<OriginalsBackend> => ({
		async begin() {
			const id = store.nextPart++;
			store.parts.set(id, new Uint8Array());
			return {
				async append(chunk) {
					if (++store.appends >= store.failAppendAt)
						throw new DOMException("full", "QuotaExceededError");
					const prev = store.parts.get(id) ?? new Uint8Array();
					const joined = new Uint8Array(prev.length + chunk.byteLength);
					joined.set(prev);
					joined.set(chunk, prev.length);
					store.parts.set(id, joined);
				},
				async commit(name) {
					const bytes = store.parts.get(id);
					if (!bytes) throw new Error("no part");
					store.parts.delete(id);
					store.files.set(name, bytes);
				},
				async abort() {
					store.parts.delete(id);
				},
			};
		},
		has: async (name, size) => {
			const file = store.files.get(name);
			return !!file && (size === undefined || file.length === size);
		},
		remove: async (name) => void store.files.delete(name),
	}),
);
vi.mock("../../originals", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../originals")>()),
	platformBackend: () => backend,
	releaseOriginal: async (path: string) => void store.files.delete(path.replace("originals/", "")),
}));

/** Set to hold the final digest until the hasher is closed, as a slow worker would. */
const hashing = vi.hoisted(() => ({ holdDigest: false, closed: 0 }));
vi.mock("../part-hash", async (importOriginal) => {
	const real = await importOriginal<typeof import("../part-hash")>();
	return {
		...real,
		openStreamHasher: async () => {
			const hasher = await real.openStreamHasher();
			let isClosed = false;
			let closed = () => {};
			const whenClosed = () =>
				new Promise<never>((_, reject) => {
					closed = () => reject(new Error("Hash worker closed"));
					if (isClosed) closed();
				});
			return {
				update: hasher.update,
				digest: () => (hashing.holdDigest ? whenClosed() : hasher.digest()),
				close: () => {
					hashing.closed++;
					isClosed = true;
					closed();
					hasher.close();
				},
			};
		},
	};
});

const logged = vi.hoisted(() => [] as string[]);
vi.mock("../../../utils/log", () => {
	const record = (...args: unknown[]) => void logged.push(args.map(String).join(" "));
	return { log: { warn: record, error: record, info: record, debug: record } };
});

const authedFetch = vi.hoisted(() => vi.fn());
vi.mock("../../authed-fetch", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../authed-fetch")>()),
	authedFetch,
}));
const { AuthedFetchError } = await import("../../authed-fetch");

const SIGNED_URL = "https://store.test/originals/abc?X-Amz-Signature=secret-signature";

/** The LESE-264.3 download route and the store behind its signed URL. */
const server = vi.hoisted(() => ({
	status: 200,
	offer: null as null | { url: string; bytes: number; sha256: string },
	file: new Uint8Array() as Uint8Array,
	chunk: 64 * 1024,
	/** Break the body off with a dropped connection after this many chunks. */
	breakAfter: Number.POSITIVE_INFINITY,
	beforeChunk: async (_index: number, _signal?: AbortSignal | null): Promise<void> => {},
	storeStatus: 200,
	fetches: [] as { url: string; credentials?: RequestCredentials }[],
}));

authedFetch.mockImplementation(async (path: string) => {
	if (!path.startsWith("/api/sync/originals/download?bookId="))
		throw new Error(`unexpected ${path}`);
	if (server.status !== 200) throw new AuthedFetchError(server.status, "", { error: "Not found" });
	return new Response(JSON.stringify(server.offer));
});

vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
	server.fetches.push({ url, credentials: init?.credentials });
	if (server.storeStatus !== 200) return new Response("nope", { status: server.storeStatus });
	const signal = init?.signal;
	let index = 0;
	const body = new ReadableStream<Uint8Array>({
		async pull(controller) {
			if (signal?.aborted) {
				controller.error(new DOMException("aborted", "AbortError"));
				return;
			}
			await server.beforeChunk(index, signal);
			if (signal?.aborted) {
				// As fetch does: the body errors with the signal's reason.
				controller.error(signal.reason ?? new DOMException("aborted", "AbortError"));
				return;
			}
			if (index >= server.breakAfter) {
				controller.error(new TypeError("network error"));
				return;
			}
			const start = index * server.chunk;
			if (start >= server.file.length) {
				controller.close();
				return;
			}
			controller.enqueue(server.file.slice(start, start + server.chunk));
			index++;
		},
	});
	return new Response(body, { status: 200 });
});

const hasFile = backend.has;
const { downloadOriginalFile, DownloadStop, STALL_TIMEOUT_MS } = await import(
	"../original-download"
);
const { REQUEST_TIMEOUT_MS } = await import("../../authed-fetch");
const { bookKeys } = await import("../../db/hooks/query-keys");
const { getBook } = await import("../../db/queries/books");

const hex = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

function makeFile(size: number, seed = 1): Uint8Array {
	const bytes = new Uint8Array(size);
	for (let i = 0; i < size; i++) bytes[i] = (i * 31 + seed) % 251;
	return bytes;
}

async function addMissingFileBook(overrides: Partial<Book> = {}): Promise<Book> {
	const sha = hex(server.file);
	const book = makeBook({
		id: "book-1",
		fileFormat: "pdf",
		originalFormat: "pdf",
		positionUnit: "page",
		filePath: null,
		originalSha256: null,
		sourceSha256: sha,
		size: 0,
		wordCount: 3000,
		wordPosition: wordPos(63),
		updatedAt: 77,
		...overrides,
	});
	await db.insert(books).values(book);
	return book;
}

async function stopOf(run: Promise<unknown>) {
	try {
		await run;
	} catch (err) {
		if (err instanceof DownloadStop) return err.failure;
		throw err;
	}
	throw new Error("the download did not stop");
}

/** Nothing of a download is left on the device, and the book is as it was. */
async function expectNothingKept(before: Book) {
	expect(store.parts.size).toBe(0);
	expect([...store.files.keys()]).toEqual([]);
	const after = await getBook(before.id);
	expect(after?.filePath).toBe(before.filePath);
	expect(after?.originalSha256).toBe(before.originalSha256);
	expect(after?.wordPosition).toBe(before.wordPosition);
	expect(after?.updatedAt).toBe(before.updatedAt);
}

beforeEach(async () => {
	await db.delete(books);
	store.files.clear();
	store.parts.clear();
	store.failAppendAt = Number.POSITIVE_INFINITY;
	store.appends = 0;
	net.online = true;
	space.free = null;
	logged.length = 0;
	server.status = 200;
	server.file = makeFile(300_000);
	server.offer = { url: SIGNED_URL, bytes: server.file.length, sha256: hex(server.file) };
	server.breakAfter = Number.POSITIVE_INFINITY;
	server.beforeChunk = async () => {};
	server.storeStatus = 200;
	server.fetches = [];
	authedFetch.mockClear();
	invalidated.length = 0;
	backend.has = hasFile;
	hashing.holdDigest = false;
	hashing.closed = 0;
});

describe("downloadOriginalFile", () => {
	it("streams the synced copy to the book under its hash name and leaves its place alone", async () => {
		const book = await addMissingFileBook();
		const seen: number[] = [];
		const outcome = await downloadOriginalFile(book, {
			onBytes: (received) => seen.push(received),
		});
		expect(outcome).toBe("attached");
		const sha = hex(server.file);
		expect(store.files.get(`${sha}.pdf`)).toEqual(server.file);
		expect(store.parts.size).toBe(0);
		const after = await getBook(book.id);
		expect(after?.filePath).toBe(`originals/${sha}.pdf`);
		expect(after?.originalSha256).toBe(sha);
		expect(after?.wordPosition).toBe(book.wordPosition);
		expect(after?.updatedAt).toBe(book.updatedAt);
		expect(seen.length).toBeGreaterThan(1);
		expect(seen.at(-1)).toBe(server.file.length);
		expect(server.fetches).toEqual([{ url: SIGNED_URL, credentials: "omit" }]);
		// What turns the open reader from the missing-file screen to the pages.
		expect(invalidated).toContainEqual({ queryKey: bookKeys.filePath(book.id), exact: true });
	});

	it("keeps a text book's original as its original and leaves its text alone (LESE-397.6)", async () => {
		const book = await addMissingFileBook({
			fileFormat: "epub",
			originalFormat: "epub",
			positionUnit: "word",
		});
		expect(await downloadOriginalFile(book)).toBe("attached");
		const sha = hex(server.file);
		expect(store.files.get(`${sha}.epub`)).toEqual(server.file);
		const after = await getBook(book.id);
		expect(after).toMatchObject({
			filePath: `originals/${sha}.epub`,
			originalSha256: sha,
			sourceSha256: sha,
			fileFormat: "epub",
			positionUnit: "word",
			wordCount: book.wordCount,
			wordPosition: book.wordPosition,
			updatedAt: book.updatedAt,
		});
		expect(invalidated).toContainEqual({ queryKey: bookKeys.detail(book.id), exact: true });
	});

	it("keeps nothing when the whole file hashes to another book, even with the size right", async () => {
		const book = await addMissingFileBook();
		server.file = makeFile(server.file.length, 7);
		expect(await stopOf(downloadOriginalFile(book))).toEqual({ kind: "mismatch" });
		await expectNothingKept(book);
	});

	it("keeps nothing when the store sends more than the offered size", async () => {
		const book = await addMissingFileBook();
		server.offer = { ...(server.offer as NonNullable<typeof server.offer>), bytes: 100_000 };
		expect(await stopOf(downloadOriginalFile(book))).toEqual({ kind: "mismatch" });
		await expectNothingKept(book);
	});

	it("refuses an offer of another file before any byte is fetched", async () => {
		const book = await addMissingFileBook();
		server.offer = { url: SIGNED_URL, bytes: 10, sha256: "0".repeat(64) };
		expect(await stopOf(downloadOriginalFile(book))).toEqual({ kind: "mismatch" });
		expect(server.fetches).toEqual([]);
		await expectNothingKept(book);
	});

	it("says how much space it needs before writing anything", async () => {
		const book = await addMissingFileBook();
		space.free = 1000;
		expect(await stopOf(downloadOriginalFile(book))).toEqual({
			kind: "space",
			needed: server.file.length,
			free: 1000,
		});
		expect(server.fetches).toEqual([]);
		await expectNothingKept(book);
	});

	it("says no space when the disk fills during the download, and removes the part", async () => {
		const book = await addMissingFileBook();
		store.failAppendAt = 3;
		expect(await stopOf(downloadOriginalFile(book))).toMatchObject({ kind: "space" });
		await expectNothingKept(book);
	});

	it("says no space when the native append runs out of disk", async () => {
		const book = await addMissingFileBook();
		const append = backend.begin;
		backend.begin = async () => {
			const writer = await (append as NonNullable<typeof append>)();
			return {
				...writer,
				append: async () => Promise.reject(new Error("ENOSPC: no space left on device")),
			};
		};
		try {
			expect(await stopOf(downloadOriginalFile(book))).toMatchObject({ kind: "space" });
		} finally {
			backend.begin = append;
		}
		await expectNothingKept(book);
	});

	it("says the connection broke when the body stops partway, and removes the part", async () => {
		const book = await addMissingFileBook();
		server.breakAfter = 2;
		expect(await stopOf(downloadOriginalFile(book))).toEqual({ kind: "network" });
		await expectNothingKept(book);
	});

	it("says the connection broke when the body sends nothing for too long, and removes the part", async () => {
		const book = await addMissingFileBook();
		const realSetTimeout = globalThis.setTimeout;
		let fireStall: (() => void) | undefined;
		const timers = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
			fn: () => void,
			ms?: number,
		) => {
			if (ms === STALL_TIMEOUT_MS) fireStall = fn;
			return realSetTimeout(fn, ms === STALL_TIMEOUT_MS ? 2 ** 31 - 1 : ms);
		}) as typeof setTimeout);
		server.beforeChunk = async (index, signal) => {
			if (index !== 2) return;
			const stalled = new Promise((resolve) => signal?.addEventListener("abort", resolve));
			fireStall?.();
			await stalled;
		};
		try {
			expect(await stopOf(downloadOriginalFile(book))).toEqual({ kind: "network" });
		} finally {
			timers.mockRestore();
		}
		await expectNothingKept(book);
	});

	it("asks the server with a deadline, so a hung request ends", async () => {
		const book = await addMissingFileBook();
		const deadline = new AbortController();
		const deadlines = vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
		authedFetch.mockImplementationOnce(
			(_path: string, init: RequestInit) =>
				new Promise((_resolve, reject) =>
					init.signal?.addEventListener("abort", () => reject(init.signal?.reason)),
				),
		);
		const download = stopOf(downloadOriginalFile(book));
		await vi.waitFor(() => expect(deadlines).toHaveBeenCalledWith(REQUEST_TIMEOUT_MS));
		deadline.abort(new DOMException("hung", "TimeoutError"));
		expect(await download).toEqual({ kind: "network" });
		deadlines.mockRestore();
		await expectNothingKept(book);
	});

	it("says offline when the connection is gone, without asking the server", async () => {
		const book = await addMissingFileBook();
		net.online = false;
		expect(await stopOf(downloadOriginalFile(book))).toEqual({ kind: "offline" });
		expect(authedFetch).not.toHaveBeenCalled();
		await expectNothingKept(book);
	});

	it("says the file is not synced when the server has no ready copy", async () => {
		const book = await addMissingFileBook();
		server.status = 404;
		expect(await stopOf(downloadOriginalFile(book))).toEqual({ kind: "not-synced" });
		await expectNothingKept(book);
	});

	it("fails on a store error or an offer that is not a signed https URL", async () => {
		const book = await addMissingFileBook();
		server.storeStatus = 403;
		expect(await stopOf(downloadOriginalFile(book))).toEqual({ kind: "failed" });
		server.storeStatus = 200;
		server.offer = { ...(server.offer as NonNullable<typeof server.offer>), url: "file:///etc/x" };
		expect(await stopOf(downloadOriginalFile(book))).toEqual({ kind: "failed" });
		await expectNothingKept(book);
	});

	it("leaves nothing behind on Cancel midway", async () => {
		const book = await addMissingFileBook();
		const controller = new AbortController();
		server.beforeChunk = async (index) => {
			if (index === 2) controller.abort();
		};
		await expect(downloadOriginalFile(book, { signal: controller.signal })).rejects.toThrow(
			"CANCELLED",
		);
		await expectNothingKept(book);
	});

	it("keeps nothing when Cancel lands while the checked file is being kept", async () => {
		const book = await addMissingFileBook();
		const controller = new AbortController();
		backend.has = async (name, size) => {
			controller.abort();
			return (hasFile as NonNullable<typeof hasFile>)(name, size);
		};
		await expect(downloadOriginalFile(book, { signal: controller.signal })).rejects.toThrow(
			"CANCELLED",
		);
		await expectNothingKept(book);
	});

	it("never replaces a file the book already has", async () => {
		const book = await addMissingFileBook({
			filePath: "originals/existing.pdf",
			originalSha256: "e".repeat(64),
		});
		expect(await downloadOriginalFile(book)).toBe("attached");
		expect(authedFetch).not.toHaveBeenCalled();
		expect(invalidated).toContainEqual({ queryKey: bookKeys.filePath(book.id), exact: true });
		const after = await getBook(book.id);
		expect(after?.filePath).toBe("originals/existing.pdf");
		expect(after?.originalSha256).toBe("e".repeat(64));
	});

	it("downloads nothing for a book that got its file after the screen read it", async () => {
		const stale = await addMissingFileBook();
		await db.update(books).set({ filePath: "originals/imported.pdf" });
		expect(await downloadOriginalFile(stale)).toBe("attached");
		expect(authedFetch).not.toHaveBeenCalled();
		expect(server.fetches).toEqual([]);
		expect((await getBook(stale.id))?.filePath).toBe("originals/imported.pdf");
	});

	it("Cancel while the whole file is being checked stops the hashing and keeps nothing", async () => {
		const book = await addMissingFileBook();
		const controller = new AbortController();
		hashing.holdDigest = true;
		server.beforeChunk = async (index) => {
			if (index * server.chunk >= server.file.length) setTimeout(() => controller.abort(), 0);
		};
		await expect(downloadOriginalFile(book, { signal: controller.signal })).rejects.toThrow(
			"CANCELLED",
		);
		expect(hashing.closed).toBeGreaterThan(0);
		await expectNothingKept(book);
	});

	it("never logs the signed URL, whatever goes wrong", async () => {
		const book = await addMissingFileBook();
		server.breakAfter = 1;
		await stopOf(downloadOriginalFile(book));
		server.storeStatus = 403;
		await stopOf(downloadOriginalFile(book));
		server.storeStatus = 200;
		server.breakAfter = Number.POSITIVE_INFINITY;
		server.file = makeFile(server.file.length, 9);
		await stopOf(downloadOriginalFile(book));
		expect(logged.join("\n")).not.toContain("secret-signature");
		expect(logged.join("\n")).not.toContain("store.test");
	});
});
