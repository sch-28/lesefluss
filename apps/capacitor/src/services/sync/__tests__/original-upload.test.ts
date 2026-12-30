// @vitest-environment node
import { createHash } from "node:crypto";
import {
	ORIGINAL_PART_BYTES,
	type OriginalReserveRequest,
	originalPartBytes,
	originalPartCount,
	wordPos,
} from "@lesefluss/core";
import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeBook } from "../../../test/book-fixture";
import { createTestDb } from "../../db/__tests__/test-db";
import { type Book, books, originalUploads } from "../../db/schema";
import type { ByteSource } from "../../originals/paths";

const { db, close } = createTestDb();
vi.mock("../../db/index", () => ({
	get db() {
		return db;
	},
}));
afterAll(close);

vi.mock("@capacitor/core", () => ({
	Capacitor: { isNativePlatform: () => false, getPlatform: () => "web" },
}));
vi.mock("@capacitor/network", () => ({
	Network: { getStatus: async () => ({ connected: true }) },
}));
const serverYields = vi.hoisted(() => ({ value: true }));
vi.mock("../server-text-originals", () => ({
	getServerYieldsTextOriginals: async () => serverYields.value,
}));
const cached = vi.hoisted(() => new Map<string, unknown>());
vi.mock("../../query-client", () => ({
	queryClient: {
		invalidateQueries: async () => {},
		setQueryData: (key: readonly string[], update: (old: unknown) => unknown) =>
			void cached.set(key.join("/"), update(cached.get(key.join("/")))),
	},
}));

const hex = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const b64 = (h: string) => Buffer.from(h, "hex").toString("base64");

/**
 * The 264.3 protocol in memory: a reservation per file, signed part URLs that
 * bind each part's checksum, and a finish that names the parts still missing.
 */
const server = vi.hoisted(() => ({
	liveBooks: new Map<string, string>(),
	stored: new Set<string>(),
	reservations: new Map<
		string,
		{ uploadId: string; sha256: string; bytes: number; parts: string[]; got: Set<number> }
	>(),
	freeBytes: Number.POSITIVE_INFINITY,
	calls: [] as string[],
	reserves: [] as OriginalReserveRequest[],
	puts: [] as number[],
	nextUploadId: 1,
	/** Before the call `path` is answered: throw to stand for a dropped connection or a lost session. */
	before: (_path: string): void => {},
	beforePut: async (_part: number): Promise<void> => {},
}));

const authedFetch = vi.hoisted(() => vi.fn());
vi.mock("../../authed-fetch", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../authed-fetch")>()),
	authedFetch,
}));
const { AuthedFetchError, REQUEST_TIMEOUT_MS } = await import("../../authed-fetch");

function answer(status: number, body: unknown): Response {
	if (status >= 400) throw new AuthedFetchError(status, JSON.stringify(body), body);
	return new Response(body === null ? null : JSON.stringify(body), { status });
}

authedFetch.mockImplementation(async (path: string, options?: { body?: string }) => {
	server.calls.push(path);
	server.before(path);
	const body = options?.body ? JSON.parse(options.body) : null;
	switch (path) {
		case "/api/sync/originals/reserve": {
			const req = body as OriginalReserveRequest;
			server.reserves.push(req);
			if (server.liveBooks.get(req.bookId) !== req.sha256)
				return answer(404, { error: "Not found" });
			if (server.stored.has(req.sha256)) return answer(200, { status: "have" });
			const open = server.reservations.get(req.sha256);
			if (open) {
				if (open.parts.join() !== req.parts.join()) return answer(409, { error: "busy" });
				return answer(200, offer(open.uploadId, req.parts.length));
			}
			if (req.bytes > server.freeBytes) {
				return answer(413, {
					error: "Not enough sync space",
					code: "CONTENT_QUOTA_EXCEEDED",
					needed: req.bytes,
					free: server.freeBytes,
					quota: 500,
				});
			}
			const uploadId = `00000000-0000-4000-8000-00000000000${server.nextUploadId++}`;
			server.reservations.set(req.sha256, { uploadId, ...req, got: new Set() });
			return answer(200, offer(uploadId, req.parts.length));
		}
		case "/api/sync/originals/parts": {
			const row = byUpload(body.uploadId);
			if (!row) return answer(404, { error: "Not found" });
			const to = Math.min(row.parts.length, body.from + 7);
			const parts = [];
			for (let n = body.from; n <= to; n++) {
				parts.push({
					partNumber: n,
					url: `https://store.test/${row.uploadId}/${n}?X-Amz-Signature=secret`,
					headers: { "x-amz-checksum-sha256": b64(row.parts[n - 1]) },
				});
			}
			return answer(200, { parts, expiresAt: 0 });
		}
		case "/api/sync/originals/complete": {
			const row = byUpload(body.uploadId);
			if (!row) return answer(404, { error: "Not found" });
			const missingParts = row.parts.map((_, i) => i + 1).filter((n) => !row.got.has(n));
			if (missingParts.length > 0) return answer(409, { error: "missing", missingParts });
			server.reservations.delete(row.sha256);
			server.stored.add(row.sha256);
			return answer(200, { status: "stored" });
		}
		case "/api/sync/originals/remove": {
			if (body.allTextBooks) return answer(204, null);
			const had = server.reservations.delete(body.sha256) || server.stored.delete(body.sha256);
			return had ? answer(204, null) : answer(404, { error: "Not found" });
		}
	}
	throw new Error(`unexpected ${path}`);
});

function offer(uploadId: string, partCount: number) {
	return { status: "upload", uploadId, partBytes: ORIGINAL_PART_BYTES, partCount, expiresAt: 0 };
}

function byUpload(uploadId: string) {
	return [...server.reservations.values()].find((row) => row.uploadId === uploadId) ?? null;
}

const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
	const [, uploadId, part] = /^https:\/\/store\.test\/([^/]+)\/(\d+)/.exec(url) ?? [];
	const partNumber = Number(part);
	await server.beforePut(partNumber);
	const row = byUpload(uploadId);
	const bytes = init.body as Uint8Array;
	const headers = init.headers as Record<string, string>;
	if (!row || headers["x-amz-checksum-sha256"] !== b64(hex(bytes))) {
		return new Response(null, { status: 400 });
	}
	server.puts.push(partNumber);
	row.got.add(partNumber);
	return new Response(null, { status: 200 });
});
vi.stubGlobal("fetch", fetchMock);

const file = vi.hoisted(() => ({
	bytes: new Uint8Array(0) as Uint8Array,
	reads: [] as [number, number][],
	onRead: async (): Promise<void> => {},
}));
vi.mock("../../originals", () => ({
	openOriginal: async (): Promise<ByteSource> => ({
		size: file.bytes.byteLength,
		read: async (offset: number, length: number) => {
			file.reads.push([offset, length]);
			await file.onRead();
			return file.bytes.slice(offset, offset + length);
		},
	}),
}));

const finishPendingLeaves = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("../../files/move-out", () => ({ finishPendingLeaves }));

const logged = vi.hoisted(() => [] as string[]);
vi.mock("../../../utils/log", () => {
	const record = (...args: unknown[]) => void logged.push(args.map(String).join(" "));
	return { log: Object.assign(record, { warn: record, error: record }) };
});

const upload = await import("../original-upload");
const { getBook, deleteBook, hardDeleteBook } = await import("../../db/queries/books");

const FILE_BYTES = 2 * ORIGINAL_PART_BYTES + 12_345;

function makeFile(size: number): Uint8Array {
	const bytes = new Uint8Array(size);
	for (let i = 0; i < size; i += 4096) bytes[i] = (i / 4096) % 251;
	return bytes;
}

async function addPageBook(overrides: Partial<Book> = {}): Promise<Book> {
	const sha = hex(file.bytes);
	const book = makeBook({
		id: "book-1",
		fileFormat: "pdf",
		positionUnit: "page",
		filePath: `originals/${sha}.pdf`,
		originalSha256: sha,
		sourceSha256: sha,
		// The text's length, which a page book does not have: never the file's size.
		size: 0,
		wordCount: 3000,
		wordPosition: wordPos(1200),
		updatedAt: 77,
		...overrides,
	});
	await db.insert(books).values(book);
	server.liveBooks.set(book.id, sha);
	return book;
}

const rows = () => db.select().from(originalUploads);

/** Holds back the upload's retry timers so a test fires them by hand; shorter timers run as usual. */
function captureRetryTimers() {
	const realSetTimeout = globalThis.setTimeout;
	const pending: (() => void)[] = [];
	const delays: number[] = [];
	const spy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
		run: () => void,
		ms?: number,
	) => {
		if ((ms ?? 0) < 30_000) return realSetTimeout(run, ms);
		delays.push(ms ?? 0);
		pending.push(run);
		return delays.length;
	}) as unknown as typeof setTimeout);
	return { delays, fire: () => pending.shift()?.(), restore: () => spy.mockRestore() };
}

beforeEach(async () => {
	upload._resetOriginalUploadsForTests();
	await db.delete(books);
	await db.delete(originalUploads);
	server.liveBooks.clear();
	server.stored.clear();
	server.reservations.clear();
	server.freeBytes = Number.POSITIVE_INFINITY;
	server.calls.length = 0;
	server.reserves.length = 0;
	serverYields.value = true;
	server.puts.length = 0;
	server.before = () => {};
	server.beforePut = async () => {};
	file.bytes = makeFile(FILE_BYTES);
	file.reads.length = 0;
	file.onRead = async () => {};
	cached.clear();
	vi.unstubAllGlobals();
	vi.stubGlobal("fetch", fetchMock);
	logged.length = 0;
	fetchMock.mockClear();
	authedFetch.mockClear();
});

describe("Sync this file: the upload", () => {
	it("sends every part with its checksum, finishes, and leaves the book as it was", async () => {
		const book = await addPageBook();
		const seen: string[] = [];
		upload.subscribeUploads(() => {
			const view = upload.getUploadView(book.id);
			if (view && seen.at(-1) !== view.phase) seen.push(view.phase);
		});

		await upload.startOriginalUpload(book);
		await upload._settledForTests();

		expect(server.stored.has(book.sourceSha256 ?? "")).toBe(true);
		expect(server.puts).toEqual([1, 2, 3]);
		expect(seen).toEqual(["preparing", "uploading", "stored"]);
		expect(upload.getUploadView(book.id)).toEqual({ phase: "stored", bytes: FILE_BYTES });
		expect(await rows()).toEqual([]);
		const reserve = authedFetch.mock.calls.find(([path]) => path.endsWith("/reserve"));
		const sent = JSON.parse(reserve?.[1].body) as OriginalReserveRequest;
		expect(sent.bytes).toBe(FILE_BYTES);
		expect(sent.parts).toHaveLength(originalPartCount(FILE_BYTES));
		sent.parts.forEach((part, i) => {
			const from = i * ORIGINAL_PART_BYTES;
			expect(part).toBe(hex(file.bytes.slice(from, from + originalPartBytes(FILE_BYTES, i + 1))));
		});
		expect(await getBook(book.id)).toEqual(book);
	});

	it("finishes a move out of the user's storage once stored, not before", async () => {
		finishPendingLeaves.mockClear();
		const book = await addPageBook();
		server.beforePut = async () => expect(finishPendingLeaves).not.toHaveBeenCalled();
		await upload.startOriginalUpload(book);
		await upload._settledForTests();
		await vi.waitFor(() => expect(finishPendingLeaves).toHaveBeenCalledTimes(1));
	});

	it("reads the file in part-sized ranges, never whole", async () => {
		const book = await addPageBook();
		await upload.startOriginalUpload(book);
		await upload._settledForTests();
		expect(Math.max(...file.reads.map(([, length]) => length))).toBe(ORIGINAL_PART_BYTES);
	});

	it("never logs a signed part URL, even when the store refuses a part", async () => {
		const book = await addPageBook();
		fetchMock.mockImplementationOnce(async () => new Response(null, { status: 400 }));
		await upload.startOriginalUpload(book);
		await upload._settledForTests();
		expect(upload.getUploadView(book.id)).toMatchObject({
			phase: "failed",
			reason: upload.UPLOAD_REASONS.rejected,
		});
		expect(logged.join("\n")).not.toContain("store.test");
		expect(logged.join("\n")).not.toContain("Signature");
		expect(JSON.stringify(await rows())).not.toContain("store.test");
	});

	it("pauses when the connection drops and, after a restart, sends only the parts still missing", async () => {
		const book = await addPageBook();
		server.beforePut = async (part) => {
			if (part === 2) throw new TypeError("Failed to fetch");
		};
		await upload.startOriginalUpload(book);
		await upload._settledForTests();
		expect(upload.getUploadView(book.id)).toMatchObject({
			phase: "paused",
			sentBytes: ORIGINAL_PART_BYTES,
		});
		const [kept] = await rows();
		expect(kept).toMatchObject({ state: "active", nextPart: 2 });
		expect(kept.partHashes).not.toBeNull();

		upload._resetOriginalUploadsForTests();
		server.beforePut = async () => {};
		file.reads.length = 0;
		await upload.resumeOriginalUploads();
		await upload._settledForTests();

		expect(server.puts).toEqual([1, 2, 3]);
		// No second hashing pass: only the two parts left are read.
		expect(file.reads.map(([offset]) => offset)).toEqual([
			ORIGINAL_PART_BYTES,
			2 * ORIGINAL_PART_BYTES,
		]);
		expect(server.stored.size).toBe(1);
		expect(await rows()).toEqual([]);
	});

	it("sends the parts the server names as missing before it finishes", async () => {
		const book = await addPageBook();
		let dropped = false;
		fetchMock.mockImplementationOnce(async (url: string) => {
			// The store lost part 1 although its PUT answered.
			dropped = url.includes("/1?");
			return new Response(null, { status: 200 });
		});
		await upload.startOriginalUpload(book);
		await upload._settledForTests();
		expect(dropped).toBe(true);
		expect(server.puts).toEqual([2, 3, 1]);
		expect(server.stored.size).toBe(1);
	});

	it("refuses up front with the numbers when the file does not fit", async () => {
		const book = await addPageBook();
		server.freeBytes = 45;
		await upload.startOriginalUpload(book);
		await upload._settledForTests();
		expect(upload.getUploadView(book.id)).toEqual({
			phase: "refused",
			bytes: FILE_BYTES,
			refusal: { needed: FILE_BYTES, free: 45, quota: 500 },
		});
		expect(fetchMock).not.toHaveBeenCalled();
		expect(await rows()).toMatchObject([{ state: "refused" }]);

		// Never retried on its own: only turning the switch on again asks the server.
		await upload.resumeOriginalUploads();
		await upload._settledForTests();
		expect(server.calls.filter((path) => path.endsWith("/reserve"))).toHaveLength(1);
	});

	it("says why it stopped and tries again on request", async () => {
		const book = await addPageBook();
		server.liveBooks.delete(book.id);
		await upload.startOriginalUpload(book);
		await upload._settledForTests();
		expect(upload.getUploadView(book.id)).toMatchObject({
			phase: "failed",
			reason: upload.UPLOAD_REASONS.notOnServer,
		});

		server.liveBooks.set(book.id, book.sourceSha256 ?? "");
		await upload.retryOriginalUpload(book.id);
		await upload._settledForTests();
		expect(upload.getUploadView(book.id)?.phase).toBe("stored");
	});

	it("tries a book that had not reached the server again on the next resume, and only that stop", async () => {
		const book = await addPageBook();
		server.liveBooks.delete(book.id);
		await upload.startOriginalUpload(book);
		await upload._settledForTests();
		expect(upload.getUploadView(book.id)).toMatchObject({ phase: "failed" });

		const other = await addPageBook({ id: "book-other", sourceSha256: "e".repeat(64) });
		await db.insert(originalUploads).values({
			bookId: other.id,
			sha256: other.sourceSha256 ?? "",
			bytes: 10,
			partHashes: null,
			uploadId: null,
			nextPart: 1,
			state: "failed",
			error: upload.UPLOAD_REASONS.unreadable,
			updatedAt: 1,
		});

		server.liveBooks.set(book.id, book.sourceSha256 ?? "");
		await upload.resumeOriginalUploads();
		await upload._settledForTests();
		expect(upload.getUploadView(book.id)?.phase).toBe("stored");
		expect((await rows()).find((r) => r.bookId === other.id)).toMatchObject({
			state: "failed",
			error: upload.UPLOAD_REASONS.unreadable,
		});
	});

	it("turning it off mid-upload stops sending and frees the reservation", async () => {
		const book = await addPageBook();
		let cancelling: Promise<void> | null = null;
		server.beforePut = async (part) => {
			if (part === 2) cancelling ??= upload.cancelOriginalUpload(book.id, book.sourceSha256 ?? "");
		};
		await upload.startOriginalUpload(book);
		await upload._settledForTests();
		await cancelling;

		expect(server.puts.length).toBeLessThan(3);
		expect(server.reservations.size).toBe(0);
		expect(server.stored.size).toBe(0);
		expect(server.calls).toContain("/api/sync/originals/remove");
		expect(server.calls).not.toContain("/api/sync/originals/complete");
		expect(await rows()).toEqual([]);
		expect(upload.getUploadView(book.id)).toBeNull();
		expect(await getBook(book.id)).toEqual(book);
	});

	it("a resume while turning it off never restarts the upload", async () => {
		const book = await addPageBook();
		let cancelling: Promise<void> | null = null;
		server.beforePut = async (part) => {
			if (part !== 2 || cancelling) return;
			cancelling = upload.cancelOriginalUpload(book.id, book.sourceSha256 ?? "");
			await upload.resumeOriginalUploads();
		};
		await upload.startOriginalUpload(book);
		await upload._settledForTests();
		await cancelling;
		await upload._settledForTests();
		expect(server.stored.size).toBe(0);
		expect(server.reservations.size).toBe(0);
		expect(server.calls.filter((path) => path.endsWith("/reserve"))).toHaveLength(1);
		expect(await rows()).toEqual([]);
		expect(upload.getUploadView(book.id)).toBeNull();
	});

	it("stops cleanly when the session is gone, keeping the upload for the same account", async () => {
		const book = await addPageBook();
		server.before = (path) => {
			if (path.endsWith("/parts")) throw new Error("Session expired");
		};
		await upload.startOriginalUpload(book);
		await upload._settledForTests();
		expect(fetchMock).not.toHaveBeenCalled();
		expect(server.calls.filter((path) => path.endsWith("/parts"))).toHaveLength(1);
		expect(await rows()).toMatchObject([{ state: "active" }]);
	});

	it("signing out forgets every open upload", async () => {
		const book = await addPageBook();
		server.freeBytes = 0;
		await upload.startOriginalUpload(book);
		await upload._settledForTests();
		await upload.clearOriginalUploads();
		expect(await rows()).toEqual([]);
		expect(upload.getUploadView(book.id)).toBeNull();
	});

	it("drops the upload of a book deleted meanwhile", async () => {
		const book = await addPageBook();
		server.beforePut = async () => {
			await db.update(books).set({ deleted: true });
		};
		await upload.startOriginalUpload(book);
		await upload._settledForTests();
		expect(server.puts.length).toBeLessThanOrEqual(1);
		expect(server.calls).not.toContain("/api/sync/originals/complete");
		expect(await rows()).toEqual([]);
	});

	it("is not offered for a file that is not the one the server knows the book by", () => {
		const base = {
			positionUnit: "page" as const,
			deleted: false,
			filePath: "originals/x.cbz",
			size: 1,
			isCopy: false,
			originalFormat: null,
		};
		expect(upload.canSyncFile({ ...base, originalSha256: "a", sourceSha256: "a" })).toBe(true);
		expect(
			upload.canSyncFile({ ...base, isCopy: true, originalSha256: "a", sourceSha256: "a" }),
			"LESE-268.4: a buddy-read copy's file stays the friend's",
		).toBe(false);
		expect(upload.canSyncFile({ ...base, originalSha256: "b", sourceSha256: "a" })).toBe(false);
		expect(
			upload.canSyncFile({ ...base, filePath: null, originalSha256: "a", sourceSha256: "a" }),
		).toBe(false);
		expect(
			upload.canSyncFile({ ...base, positionUnit: "word", originalSha256: "a", sourceSha256: "a" }),
		).toBe(false);
	});

	it("syncs a text book's FB2, DOCX, MOBI or AZW3 original like an EPUB one (LESE-412.4)", () => {
		const textBook = {
			positionUnit: "word" as const,
			deleted: false,
			size: 1,
			isCopy: false,
			originalSha256: "a",
			sourceSha256: "a",
		};
		for (const format of ["epub", "fb2", "fbz", "docx", "mobi", "azw3", "azw"]) {
			const book = { ...textBook, filePath: `originals/a.${format}`, originalFormat: format };
			expect(upload.canSyncFile(book), format).toBe(true);
		}
	});

	it("takes the size from the file, never from the book's text length", async () => {
		const book = await addPageBook();
		expect(book.size).toBe(0);
		expect(await upload.originalFileBytes(book.filePath ?? "")).toBe(FILE_BYTES);
		server.freeBytes = 45;
		await upload.startOriginalUpload(book);
		await upload._settledForTests();
		expect(upload.getUploadView(book.id)).toMatchObject({ bytes: FILE_BYTES });
		expect(await rows()).toMatchObject([{ bytes: FILE_BYTES }]);
	});

	it("tells the server's list about the stored file at once", async () => {
		const book = await addPageBook();
		cached.set("sync/cloud-storage/synced-files", { files: [], usedBytes: 0, quotaBytes: 500 });
		await upload.startOriginalUpload(book);
		await upload._settledForTests();
		expect(cached.get("sync/cloud-storage/synced-files")).toMatchObject({
			files: [{ sha256: book.sourceSha256, bytes: FILE_BYTES }],
		});
		upload.dropStoredView(book.id);
		expect(upload.getUploadView(book.id)).toBeNull();
	});

	it("sends a one-part file with the file's own fingerprint as its only part", async () => {
		file.bytes = makeFile(1000);
		const book = await addPageBook();
		await upload.startOriginalUpload(book);
		await upload._settledForTests();
		const reserve = authedFetch.mock.calls.find(([path]) => path.endsWith("/reserve"));
		expect(JSON.parse(reserve?.[1].body).parts).toEqual([book.sourceSha256]);
		expect(server.puts).toEqual([1]);
	});

	it("asks for signed URLs in windows of eight parts", async () => {
		file.bytes = makeFile(8 * ORIGINAL_PART_BYTES + 100);
		const book = await addPageBook();
		await upload.startOriginalUpload(book);
		await upload._settledForTests();
		const froms = authedFetch.mock.calls
			.filter(([path]) => path.endsWith("/parts"))
			.map(([, options]) => JSON.parse(options.body).from);
		expect(froms).toEqual([1, 9]);
		expect(server.puts).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
		expect(server.stored.size).toBe(1);
	});

	it("signs a part once more when the store refuses its URL, and stops when it refuses again", async () => {
		const book = await addPageBook();
		fetchMock.mockImplementationOnce(async () => new Response(null, { status: 403 }));
		await upload.startOriginalUpload(book);
		await upload._settledForTests();
		expect(upload.getUploadView(book.id)?.phase).toBe("stored");
		const froms = authedFetch.mock.calls
			.filter(([path]) => path.endsWith("/parts"))
			.map(([, options]) => JSON.parse(options.body).from);
		expect(froms).toEqual([1, 1]);

		await db.delete(books);
		server.stored.clear();
		authedFetch.mockClear();
		const again = await addPageBook();
		fetchMock
			.mockImplementationOnce(async () => new Response(null, { status: 403 }))
			.mockImplementationOnce(async () => new Response(null, { status: 403 }));
		await upload.startOriginalUpload(again);
		await upload._settledForTests();
		expect(upload.getUploadView(again.id)).toMatchObject({
			phase: "failed",
			reason: upload.UPLOAD_REASONS.rejected,
		});
	});

	it("takes the space again when the reservation lapsed, then gives up", async () => {
		const book = await addPageBook();
		server.before = (path) => {
			if (path.endsWith("/parts")) server.reservations.clear();
		};
		await upload.startOriginalUpload(book);
		await upload._settledForTests();
		expect(server.calls.filter((path) => path.endsWith("/reserve"))).toHaveLength(3);
		expect(fetchMock).not.toHaveBeenCalled();
		expect(upload.getUploadView(book.id)).toMatchObject({
			phase: "failed",
			reason: upload.UPLOAD_REASONS.serverDown,
		});
	});

	it("reads the file again after the server found its parts were not this file", async () => {
		const book = await addPageBook();
		let refuseOnce = true;
		server.before = (path) => {
			if (path.endsWith("/complete") && refuseOnce) {
				refuseOnce = false;
				throw new AuthedFetchError(422, "{}", { error: "Checksum mismatch" });
			}
		};
		await upload.startOriginalUpload(book);
		await upload._settledForTests();
		expect(upload.getUploadView(book.id)).toMatchObject({
			phase: "failed",
			reason: upload.UPLOAD_REASONS.rejected,
		});
		expect(await rows()).toMatchObject([{ partHashes: null, uploadId: null, nextPart: 1 }]);

		file.reads.length = 0;
		await upload.retryOriginalUpload(book.id);
		await upload._settledForTests();
		expect(server.stored.size).toBe(1);
		// Hashed once more and sent once more: every part read twice.
		expect(file.reads).toHaveLength(2 * originalPartCount(FILE_BYTES));
	});

	it("keeps the hashes of a refused file when the switch goes on again", async () => {
		const book = await addPageBook();
		server.freeBytes = 45;
		await upload.startOriginalUpload(book);
		await upload._settledForTests();
		server.freeBytes = Number.POSITIVE_INFINITY;
		file.reads.length = 0;
		await upload.startOriginalUpload(book);
		await upload._settledForTests();
		expect(server.stored.size).toBe(1);
		expect(file.reads).toHaveLength(originalPartCount(FILE_BYTES));
	});

	it.each([
		[409, upload.UPLOAD_REASONS.busy],
		[429, upload.UPLOAD_REASONS.tooMany],
		[503, upload.UPLOAD_REASONS.notSetUp],
		[500, upload.UPLOAD_REASONS.serverDown],
		[400, upload.UPLOAD_REASONS.rejected],
	])("says why the server refused with %i", async (status, reason) => {
		const book = await addPageBook();
		server.before = (path) => {
			if (path.endsWith("/reserve")) throw new AuthedFetchError(status, "{}", { error: "x" });
		};
		await upload.startOriginalUpload(book);
		await upload._settledForTests();
		expect(upload.getUploadView(book.id)).toEqual({ phase: "failed", bytes: FILE_BYTES, reason });
	});

	it("never stores a refusal it cannot read as numbers", async () => {
		const book = await addPageBook();
		server.before = (path) => {
			if (path.endsWith("/reserve")) {
				throw new AuthedFetchError(413, "{}", { needed: "<b>", free: -1, quota: 5 });
			}
		};
		await upload.startOriginalUpload(book);
		await upload._settledForTests();
		expect(upload.getUploadView(book.id)).toMatchObject({
			phase: "failed",
			reason: upload.UPLOAD_REASONS.rejected,
		});
	});

	it("waits while offline and tries again, without counting it as a failure", async () => {
		vi.stubGlobal("navigator", { onLine: false });
		const timers = captureRetryTimers();
		const book = await addPageBook();
		await upload.startOriginalUpload(book);
		await upload._settledForTests();
		expect(upload.getUploadView(book.id)).toMatchObject({ phase: "paused", offline: true });
		expect(fetchMock).not.toHaveBeenCalled();
		expect(timers.delays).toEqual([30_000]);

		vi.stubGlobal("navigator", { onLine: true });
		timers.fire();
		await new Promise((resolve) => setTimeout(resolve, 0));
		await upload._settledForTests();
		expect(server.stored.size).toBe(1);
		timers.restore();
	});

	it("backs off while the connection keeps breaking off online, then stops with a reason", async () => {
		const timers = captureRetryTimers();
		const book = await addPageBook();
		server.beforePut = async () => {
			throw new TypeError("Failed to fetch");
		};
		await upload.startOriginalUpload(book);
		await upload._settledForTests();
		expect(upload.getUploadView(book.id)).toMatchObject({ phase: "paused", offline: false });
		for (let i = 0; i < 4; i++) {
			timers.fire();
			await new Promise((resolve) => setTimeout(resolve, 0));
			await upload._settledForTests();
		}
		expect(timers.delays).toEqual([30_000, 60_000, 120_000, 240_000]);
		expect(upload.getUploadView(book.id)).toMatchObject({
			phase: "failed",
			reason: upload.UPLOAD_REASONS.connection,
		});
		expect(server.puts).toEqual([]);
		expect(fetchMock).toHaveBeenCalledTimes(5);
		timers.restore();
	});

	it("counts a part that never answers as a broken connection once its time is up", async () => {
		const timers = captureRetryTimers();
		const deadlines: { ms: number; controller: AbortController }[] = [];
		vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
			const controller = new AbortController();
			deadlines.push({ ms, controller });
			return controller.signal;
		});
		const book = await addPageBook();
		let hung = () => {};
		const hanging = new Promise<void>((resolve) => {
			hung = resolve;
		});
		fetchMock.mockImplementationOnce(
			(_url: string, init: RequestInit) =>
				new Promise<Response>((_, reject) => {
					hung();
					init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
				}),
		);
		await upload.startOriginalUpload(book);
		await hanging;
		const part = deadlines.find((d) => d.ms === upload.PART_TIMEOUT_MS);
		expect(deadlines.some((d) => d.ms === REQUEST_TIMEOUT_MS)).toBe(true);
		part?.controller.abort(new DOMException("The operation timed out.", "TimeoutError"));
		await upload._settledForTests();
		expect(upload.getUploadView(book.id)).toMatchObject({ phase: "paused", offline: false });
		expect(timers.delays).toEqual([30_000]);
		vi.mocked(AbortSignal.timeout).mockRestore();
		timers.restore();
	});

	it("never reserves space for a book deleted while its file was being read", async () => {
		const book = await addPageBook();
		file.onRead = async () => {
			await db.update(books).set({ deleted: true });
		};
		await upload.startOriginalUpload(book);
		await upload._settledForTests();
		expect(server.calls).not.toContain("/api/sync/originals/reserve");
		expect(await rows()).toEqual([]);
		expect(upload.getUploadView(book.id)).toBeNull();
	});

	it("signing out mid-upload stops it and leaves nothing for the next account", async () => {
		const book = await addPageBook();
		let clearing: Promise<void> | null = null;
		server.beforePut = async (part) => {
			if (part === 2) clearing ??= upload.clearOriginalUploads();
		};
		await upload.startOriginalUpload(book);
		await upload._settledForTests();
		await clearing;
		expect(server.calls).not.toContain("/api/sync/originals/complete");
		expect(await rows()).toEqual([]);
		expect(upload.getUploadView(book.id)).toBeNull();
	});

	it("removing a book removes its open upload; a merged-away copy hands it to the kept book", async () => {
		server.freeBytes = 45;
		const book = await addPageBook();
		await upload.startOriginalUpload(book);
		await upload._settledForTests();
		await deleteBook(book.id);
		expect(await rows()).toEqual([]);

		const hard = await addPageBook({ id: "book-2" });
		await upload.startOriginalUpload(hard);
		await upload._settledForTests();
		await hardDeleteBook(hard.id);
		expect(await rows()).toEqual([]);

		const merged = await addPageBook({ id: "book-3" });
		await addPageBook({ id: "book-4" });
		await upload.startOriginalUpload(merged);
		await upload._settledForTests();
		await deleteBook(merged.id, "book-4");
		expect(await rows()).toMatchObject([{ bookId: "book-4", state: "refused" }]);
	});

	it("an upload that finds its book merged away before deleteBook moved the row carries on as the kept book", async () => {
		const merged = await addPageBook({ id: "book-5" });
		await addPageBook({ id: "book-6" });
		server.beforePut = async () => {
			throw new TypeError("Failed to fetch");
		};
		await upload.startOriginalUpload(merged);
		await upload._settledForTests();
		expect(await rows()).toMatchObject([{ bookId: "book-5", state: "active" }]);
		await db
			.update(books)
			.set({ deleted: true, mergedInto: "book-6" })
			.where(eq(books.id, "book-5"));

		upload._resetOriginalUploadsForTests();
		server.beforePut = async () => {};
		await upload.resumeOriginalUploads();
		await upload._settledForTests();
		expect(await rows()).toEqual([]);
		expect(upload.getUploadView("book-5")).toBeNull();
		expect(upload.getUploadView("book-6")).toMatchObject({ phase: "stored" });
	});

	it("shows each open upload as it was after a restart", async () => {
		const at = { sha256: "a".repeat(64), bytes: FILE_BYTES, uploadId: null, updatedAt: 1 };
		await db.insert(originalUploads).values([
			{
				...at,
				bookId: "b-refused",
				partHashes: "[]",
				nextPart: 1,
				state: "refused",
				error: JSON.stringify({ needed: 9, free: 4, quota: 10 }),
			},
			{
				...at,
				bookId: "b-failed",
				partHashes: "[]",
				nextPart: 1,
				state: "failed",
				error: upload.UPLOAD_REASONS.busy,
			},
			{ ...at, bookId: "b-active", partHashes: "[]", nextPart: 2, state: "active", error: null },
		]);
		await upload.loadOriginalUploads();
		expect(upload.getUploadView("b-refused")).toEqual({
			phase: "refused",
			bytes: FILE_BYTES,
			refusal: { needed: 9, free: 4, quota: 10 },
		});
		expect(upload.getUploadView("b-failed")).toMatchObject({ reason: upload.UPLOAD_REASONS.busy });
		expect(upload.getUploadView("b-active")).toEqual({
			phase: "paused",
			bytes: FILE_BYTES,
			sentBytes: ORIGINAL_PART_BYTES,
			offline: false,
		});
	});

	it("a load begun before a sign-out never shows the old account's uploads", async () => {
		await db.insert(originalUploads).values({
			bookId: "b-old",
			sha256: "a".repeat(64),
			bytes: 1,
			partHashes: null,
			uploadId: null,
			nextPart: 1,
			state: "failed",
			error: "x",
			updatedAt: 1,
		});
		const loading = upload.loadOriginalUploads();
		await upload.clearOriginalUploads();
		await loading;
		expect(upload.getUploadView("b-old")).toBeNull();
	});
});

describe("A text book's original, sent by default (LESE-397.6)", () => {
	const text = {
		positionUnit: "word" as const,
		fileFormat: "epub" as const,
		originalFormat: "epub",
	};

	it("counts a text book's kept original, never a pasted text or a friend's copy", () => {
		const base = {
			...text,
			deleted: false,
			filePath: "originals/x.epub",
			size: 1,
			isCopy: false,
			originalSha256: "a",
			sourceSha256: "a",
		};
		expect(upload.canSyncFile(base)).toBe(true);
		expect(upload.canSyncFile({ ...base, originalFormat: "EPUB" })).toBe(true);
		expect(upload.canSyncFile({ ...base, originalFormat: null }), "pasted or web text").toBe(false);
		expect(upload.canSyncFile({ ...base, originalFormat: "exe" })).toBe(false);
		expect(upload.canSyncFile({ ...base, isCopy: true })).toBe(false);
		expect(upload.canSyncFile({ ...base, originalSha256: "b" }), "after an upgrade").toBe(false);
	});

	it("uploads the original once queued, unasked, with no row left and no view to show", async () => {
		const book = await addPageBook(text);
		cached.set("sync/cloud-storage/synced-files", { files: [], usedBytes: 0, quotaBytes: 500 });
		const seen: unknown[] = [];
		const unsubscribe = upload.subscribeUploads(() => seen.push(upload.getUploadView(book.id)));
		await upload.queueTextOriginalUpload(book.id);
		await upload._settledForTests();
		unsubscribe();
		expect(server.stored.has(book.sourceSha256 ?? "")).toBe(true);
		expect(server.reserves).toMatchObject([{ unasked: true }]);
		expect(await rows()).toEqual([]);
		expect(seen.filter(Boolean)).toEqual([]);
		expect(upload.getUploadView(book.id)).toBeNull();
		expect(cached.get("sync/cloud-storage/synced-files")).toMatchObject({
			files: [{ sha256: book.sourceSha256, yields: true }],
		});
	});

	it("sends nothing to a server where it would count in full, nor for a book kept in the user's storage", async () => {
		serverYields.value = false;
		const book = await addPageBook(text);
		await upload.queueTextOriginalUpload(book.id);
		serverYields.value = true;
		const placed = await addPageBook({
			...text,
			id: "placed01",
			sourceConnectorId: "c1",
			sourcePath: "/books/x.epub",
		});
		await upload.queueTextOriginalUpload(placed.id);
		await upload._settledForTests();
		expect(await rows()).toEqual([]);
		expect(server.calls).toEqual([]);
	});

	it("waits offline without a view, then sends it", async () => {
		const timers = captureRetryTimers();
		const book = await addPageBook(text);
		let down = true;
		server.before = (path) => {
			if (down && path.endsWith("/reserve")) throw new TypeError("Failed to fetch");
		};
		await upload.queueTextOriginalUpload(book.id);
		await upload._settledForTests();
		expect(upload.getUploadView(book.id)).toBeNull();
		expect(await rows()).toMatchObject([{ state: "auto" }]);

		down = false;
		timers.fire();
		await new Promise((resolve) => setTimeout(resolve, 0));
		await upload._settledForTests();
		expect(server.stored.has(book.sourceSha256 ?? "")).toBe(true);
		expect(upload.getUploadView(book.id)).toBeNull();
		timers.restore();
	});

	it("leaves the original here when the server won't take it, and tries again when it is busy", async () => {
		const rejected = await addPageBook(text);
		server.before = (path) => {
			if (path.endsWith("/reserve"))
				throw new AuthedFetchError(400, "{}", { error: "Invalid request" });
		};
		await upload.queueTextOriginalUpload(rejected.id);
		await upload._settledForTests();
		expect(await rows()).toEqual([]);

		const busy = await addPageBook({ ...text, id: "busy0001" });
		server.before = (path) => {
			if (path.endsWith("/reserve")) throw new AuthedFetchError(409, "{}", { error: "busy" });
		};
		await upload.queueTextOriginalUpload(busy.id);
		await upload._settledForTests();
		expect(await rows()).toMatchObject([{ bookId: busy.id, state: "auto" }]);
		expect(upload.getUploadView(busy.id)).toBeNull();
	});

	it("never queues a page book's file, which the user sends on purpose", async () => {
		const book = await addPageBook();
		await upload.queueTextOriginalUpload(book.id);
		await upload._settledForTests();
		expect(await rows()).toEqual([]);
		expect(server.calls).toEqual([]);
	});

	it("leaves the original on this device without a refusal when the space is not there", async () => {
		const book = await addPageBook(text);
		server.freeBytes = 10;
		await upload.queueTextOriginalUpload(book.id);
		await upload._settledForTests();
		expect(server.calls).toContain("/api/sync/originals/reserve");
		expect(await rows()).toEqual([]);
		expect(upload.getUploadView(book.id)).toBeNull();
		expect(server.stored.size).toBe(0);
	});

	it("waits quietly for a book the server doesn't know yet, and sends it after the next sync", async () => {
		const book = await addPageBook(text);
		server.liveBooks.clear();
		await upload.queueTextOriginalUpload(book.id);
		await upload._settledForTests();
		expect(await rows()).toMatchObject([{ bookId: book.id, state: "auto" }]);
		expect(upload.getUploadView(book.id)).toBeNull();

		server.liveBooks.set(book.id, book.sourceSha256 ?? "");
		await upload.resumeOriginalUploads();
		await upload._settledForTests();
		expect(server.stored.has(book.sourceSha256 ?? "")).toBe(true);
		expect(await rows()).toEqual([]);
	});

	it("keeps a waiting row out of the views after a restart", async () => {
		const book = await addPageBook(text);
		server.liveBooks.clear();
		await upload.queueTextOriginalUpload(book.id);
		await upload._settledForTests();
		upload._resetOriginalUploadsForTests();
		await upload.loadOriginalUploads();
		expect(upload.getUploadView(book.id)).toBeNull();
	});

	it("leaves an open upload the user started as it is", async () => {
		const book = await addPageBook(text);
		server.freeBytes = 10;
		await upload.startOriginalUpload(book);
		await upload._settledForTests();
		await upload.queueTextOriginalUpload(book.id);
		await upload._settledForTests();
		expect(await rows()).toMatchObject([{ state: "refused" }]);
		expect(upload.getUploadView(book.id)).toMatchObject({ phase: "refused" });
	});

	it("Remove all forgets this device's unsent ones before the server removes the rest", async () => {
		const waiting = await addPageBook(text);
		server.liveBooks.clear();
		await upload.queueTextOriginalUpload(waiting.id);
		await upload._settledForTests();
		const chosen = await addPageBook({ ...text, id: "chosen01" });
		await db.insert(originalUploads).values({
			bookId: chosen.id,
			sha256: chosen.sourceSha256 ?? "",
			bytes: 1,
			state: "failed",
			error: "network",
			nextPart: 1,
			updatedAt: 1,
		});
		server.calls.length = 0;

		await upload.removeAllTextOriginals();
		expect((await rows()).map((row) => row.bookId)).toEqual([chosen.id]);
		expect(server.calls).toEqual(["/api/sync/originals/remove"]);
	});
});
