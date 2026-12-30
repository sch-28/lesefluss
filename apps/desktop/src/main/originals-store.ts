import { createHash, type Hash, randomBytes } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

// The desktop originals store (LESE-126.6): book files under userData/originals,
// named as the app names them (apps/capacitor/src/services/originals/paths.ts).
// Every name must match one of the two patterns, so no request can leave the
// folder, and a part takes a stored name only when its SHA-256 is that name's, so
// the page cannot put other bytes under a book's name. importFile's source path
// comes from the preload (webUtils.getPathForFile), never from the page.

const STORED_NAME = /^[0-9a-f]{64}\.[a-z0-9]{1,8}$/;
const PART_NAME = /^incoming-[a-z0-9]{1,40}\.part$/;

export const isStoredName = (name: unknown): name is string =>
	typeof name === "string" && STORED_NAME.test(name);
export const isPartName = (name: unknown): name is string =>
	typeof name === "string" && PART_NAME.test(name);
const isStoreName = (name: unknown): name is string => isStoredName(name) || isPartName(name);

/** Error codes the app's import already knows (pages/library/import-errors.ts). */
export type ImportCode = "CANCELLED" | "FILE_TOO_LARGE" | "STORAGE_FULL" | "FILE_READ_FAILED";

export class OriginalsError extends Error {
	constructor(readonly code: ImportCode | "BAD_NAME" | "NOT_FOUND") {
		super(code);
	}
}

export type ImportOptions = {
	maxBytes: number;
	signal?: AbortSignal;
	onBytes?: (copied: number) => void;
	/** E2E only: a pause per chunk, so a test can cancel a copy in the middle. */
	chunkDelayMs?: number;
};

export type ImportedPart = { part: string; sha256: string; size: number };

/** Above the app's largest page-file cap (PAGE_FILE_CAPS); the app's own limit is checked first. */
export const PART_MAX_BYTES = 2 * 1024 ** 3;

const PROGRESS_INTERVAL_MS = 100;
const COPY_CHUNK_BYTES = 1024 * 1024;

function newPartName(): string {
	return `incoming-${Date.now().toString(36)}${randomBytes(6).toString("hex")}.part`;
}

function codeOf(err: unknown, signal?: AbortSignal): ImportCode {
	if (signal?.aborted) return "CANCELLED";
	if (err instanceof OriginalsError && err.code !== "BAD_NAME" && err.code !== "NOT_FOUND")
		return err.code;
	if ((err as NodeJS.ErrnoException | null)?.code === "ENOSPC") return "STORAGE_FULL";
	return "FILE_READ_FAILED";
}

export type OriginalsStore = ReturnType<typeof createOriginalsStore>;

export function createOriginalsStore(root: string, { partMaxBytes = PART_MAX_BYTES } = {}) {
	const fileOf = (name: unknown): string => {
		if (!isStoreName(name)) throw new OriginalsError("BAD_NAME");
		return path.join(root, name);
	};
	const ensureRoot = () => fs.mkdir(root, { recursive: true });
	/** Hashes of the parts this process wrote; a part from before a restart is hashed on commit. */
	const partHashes = new Map<string, Hash | string>();
	const partQueues = new Map<string, Promise<unknown>>();

	/** One write or rename of a part at a time, so its cached hash always describes its bytes. */
	function onePartAtATime<T>(part: string, run: () => Promise<T>): Promise<T> {
		const next = (partQueues.get(part) ?? Promise.resolve()).catch(() => {}).then(run);
		partQueues.set(part, next);
		const forget = () => {
			if (partQueues.get(part) === next) partQueues.delete(part);
		};
		next.then(forget, forget);
		return next;
	}

	/** Size of a regular file under `name`, null when there is none; a link never counts. */
	async function sizeOf(name: string): Promise<number | null> {
		try {
			const info = await fs.lstat(fileOf(name));
			return info.isFile() ? info.size : null;
		} catch (err) {
			if (err instanceof OriginalsError) throw err;
			return null;
		}
	}

	async function begin(): Promise<string> {
		await ensureRoot();
		const part = newPartName();
		await fs.writeFile(fileOf(part), new Uint8Array(0), { flag: "wx" });
		partHashes.set(part, createHash("sha256"));
		return part;
	}

	async function append(part: string, bytes: Uint8Array): Promise<void> {
		if (!isPartName(part)) throw new OriginalsError("BAD_NAME");
		return onePartAtATime(part, () => appendNow(part, bytes));
	}

	async function appendNow(part: string, bytes: Uint8Array): Promise<void> {
		// "r+" refuses a part that begin did not make, so append never creates files.
		const handle = await fs.open(fileOf(part), "r+");
		try {
			const { size } = await handle.stat();
			if (size + bytes.byteLength > partMaxBytes) throw new OriginalsError("FILE_TOO_LARGE");
			const hash = partHashes.get(part);
			// A write that fails part-way leaves a part no hash describes: hash the file on commit.
			partHashes.delete(part);
			await handle.write(bytes, 0, bytes.byteLength, size);
			if (typeof hash === "object") partHashes.set(part, hash.update(bytes));
		} finally {
			await handle.close();
		}
	}

	async function hashOfFile(file: string): Promise<string> {
		const hash = createHash("sha256");
		for await (const chunk of createReadStream(file, { highWaterMark: COPY_CHUNK_BYTES }))
			hash.update(chunk as Buffer);
		return hash.digest("hex");
	}

	/** Gives a part its stored name; the name's hash must be the part's, so a same name holds the same bytes. */
	async function rename(from: string, to: string): Promise<void> {
		if (!isPartName(from) || !isStoredName(to)) throw new OriginalsError("BAD_NAME");
		return onePartAtATime(from, () => renameNow(from, to));
	}

	async function renameNow(from: string, to: string): Promise<void> {
		const known = partHashes.get(from);
		partHashes.delete(from);
		const sha256 =
			typeof known === "string"
				? known
				: (known?.digest("hex") ?? (await hashOfFile(fileOf(from))));
		if (!to.startsWith(`${sha256}.`)) throw new OriginalsError("BAD_NAME");
		await fs.rename(fileOf(from), fileOf(to));
	}

	async function remove(name: string): Promise<void> {
		partHashes.delete(name);
		await fs.rm(fileOf(name), { force: true });
	}

	/**
	 * Copy the file at `source` into a new part, hashing it on the way. On any
	 * failure or cancel the part is gone before this rejects.
	 */
	async function importFile(source: string, options: ImportOptions): Promise<ImportedPart> {
		const { maxBytes, signal, onBytes, chunkDelayMs } = options;
		if (signal?.aborted) throw new OriginalsError("CANCELLED");
		if (!path.isAbsolute(source)) throw new OriginalsError("FILE_READ_FAILED");
		const info = await fs.stat(source).catch(() => null);
		if (!info?.isFile()) throw new OriginalsError("FILE_READ_FAILED");
		if (info.size > maxBytes) throw new OriginalsError("FILE_TOO_LARGE");
		await ensureRoot();
		const part = newPartName();
		const hash = createHash("sha256");
		let size = 0;
		let reportedAt = 0;
		try {
			await pipeline(
				createReadStream(source, { highWaterMark: COPY_CHUNK_BYTES }),
				async function* (chunks: AsyncIterable<Buffer>) {
					for await (const chunk of chunks) {
						size += chunk.byteLength;
						if (size > maxBytes) throw new OriginalsError("FILE_TOO_LARGE");
						hash.update(chunk);
						const now = Date.now();
						if (now - reportedAt >= PROGRESS_INTERVAL_MS) {
							reportedAt = now;
							onBytes?.(size);
						}
						if (chunkDelayMs) await new Promise((resolve) => setTimeout(resolve, chunkDelayMs));
						yield chunk;
					}
				},
				createWriteStream(fileOf(part), { flags: "wx" }),
				{ signal },
			);
			if (signal?.aborted) throw new OriginalsError("CANCELLED");
		} catch (err) {
			await remove(part).catch(() => {});
			throw new OriginalsError(codeOf(err, signal));
		}
		onBytes?.(size);
		const sha256 = hash.digest("hex");
		partHashes.set(part, sha256);
		return { part, sha256, size };
	}

	return {
		root,
		async has(name: string, size?: number): Promise<boolean> {
			const actual = await sizeOf(name);
			return actual !== null && (size === undefined || actual === size);
		},
		async size(name: string): Promise<number> {
			const actual = await sizeOf(name);
			if (actual === null) throw new OriginalsError("NOT_FOUND");
			return actual;
		},
		async list(): Promise<{ name: string; modifiedAt: number }[]> {
			const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
			const files = await Promise.all(
				entries
					.filter((entry) => entry.isFile() && isStoreName(entry.name))
					.map(async (entry) => {
						const info = await fs.lstat(path.join(root, entry.name)).catch(() => null);
						return info ? { name: entry.name, modifiedAt: info.mtimeMs } : null;
					}),
			);
			return files.filter((file) => file !== null);
		},
		remove,
		rename,
		begin,
		append,
		commit: rename,
		abort: remove,
		/** Bytes free on the disk that holds the store; null when the system cannot say. */
		async freeBytes(): Promise<number | null> {
			try {
				await ensureRoot();
				const stats = await fs.statfs(root);
				return stats.bavail * stats.bsize;
			} catch {
				return null;
			}
		},
		importFile,
		/** `length` bytes of a stored file from `offset`; a range past its end is NOT_FOUND. */
		async readRange(name: string, offset: number, length: number): Promise<Uint8Array> {
			if (!isStoredName(name)) throw new OriginalsError("BAD_NAME");
			const size = await sizeOf(name);
			if (size === null) throw new OriginalsError("NOT_FOUND");
			if (offset + length > size) throw new OriginalsError("NOT_FOUND");
			const handle = await fs.open(fileOf(name), "r");
			try {
				const bytes = new Uint8Array(length);
				let read = 0;
				while (read < length) {
					const { bytesRead } = await handle.read(bytes, read, length - read, offset + read);
					if (bytesRead === 0) throw new OriginalsError("NOT_FOUND");
					read += bytesRead;
				}
				return bytes;
			} finally {
				await handle.close();
			}
		},
		/** A stored file copied to `target` (a path the user chose in a save dialog). */
		async exportTo(name: string, target: string): Promise<void> {
			if (!isStoredName(name)) throw new OriginalsError("BAD_NAME");
			if ((await sizeOf(name)) === null) throw new OriginalsError("NOT_FOUND");
			await fs.copyFile(fileOf(name), target);
		},
	};
}

export type ByteRange = { start: number; end: number };

/**
 * A `Range` header against a file of `size` bytes: null without one, "invalid"
 * for anything but one satisfiable `bytes=a-b`, `bytes=a-` or `bytes=-n`.
 */
export function parseRange(header: string | null, size: number): ByteRange | null | "invalid" {
	if (header === null) return null;
	const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
	if (!match || (match[1] === "" && match[2] === "")) return "invalid";
	if (match[1] === "") {
		const suffix = Number(match[2]);
		if (suffix === 0 || size === 0) return "invalid";
		return { start: Math.max(0, size - suffix), end: size - 1 };
	}
	const start = Number(match[1]);
	const end = match[2] === "" ? size - 1 : Math.min(Number(match[2]), size - 1);
	if (start >= size || end < start) return "invalid";
	return { start, end };
}

export type OriginalRequestRecord = {
	name: string;
	range: string | null;
	status: number;
	bytes: number;
};

export type AnswerOptions = {
	/** The app page's origin, the only one CORS lets read the answer. */
	pageOrigin: string;
	onServed?: (record: OriginalRequestRecord) => void;
};

/**
 * The answer to `original://local/<name>`: a stored file, by ranges (206) or
 * whole (200), readable only by the app's page. Electron hands protocol.handle
 * no Origin, so the answer cannot check one: it names the app's page, and
 * Chromium's CORS check keeps any other origin from reading it.
 */
export async function answerOriginal(
	store: Pick<OriginalsStore, "root">,
	request: Request,
	{ pageOrigin, onServed }: AnswerOptions,
): Promise<Response> {
	const headers = new Headers({
		"X-Content-Type-Options": "nosniff",
		"Access-Control-Allow-Origin": pageOrigin,
		"Access-Control-Expose-Headers": "Content-Range, Content-Length, Accept-Ranges",
	});
	const refuse = (status: number) => new Response(null, { status, headers });
	if (request.method === "OPTIONS") {
		headers.set("Access-Control-Allow-Methods", "GET, HEAD");
		headers.set("Access-Control-Allow-Headers", "Range");
		return refuse(204);
	}
	if (request.method !== "GET" && request.method !== "HEAD") return refuse(405);
	const url = new URL(request.url);
	const name = url.pathname.slice(1);
	if (url.host !== "local" || url.search !== "" || !isStoredName(name)) return refuse(404);
	const file = path.join(store.root, name);
	const info = await fs.lstat(file).catch(() => null);
	if (!info?.isFile()) return refuse(404);
	const rangeHeader = request.headers.get("Range");
	const range = parseRange(rangeHeader, info.size);
	const record = (status: number, bytes: number) =>
		onServed?.({ name, range: rangeHeader, status, bytes });
	headers.set("Accept-Ranges", "bytes");
	headers.set("Content-Type", "application/octet-stream");
	headers.set("Cache-Control", "no-store");
	if (range === "invalid") {
		headers.set("Content-Range", `bytes */${info.size}`);
		record(416, 0);
		return refuse(416);
	}
	const { start, end } = range ?? { start: 0, end: info.size - 1 };
	const length = end - start + 1;
	headers.set("Content-Length", String(length));
	if (range) headers.set("Content-Range", `bytes ${start}-${end}/${info.size}`);
	const status = range ? 206 : 200;
	record(status, request.method === "HEAD" ? 0 : length);
	const body =
		request.method === "HEAD" || length === 0
			? null
			: (Readable.toWeb(createReadStream(file, { start, end })) as ReadableStream<Uint8Array>);
	return new Response(body, { status, headers });
}
