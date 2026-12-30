import { z } from "zod";
import {
	AuthedFetchError,
	anySignal,
	authedFetch,
	REQUEST_TIMEOUT_MS,
	withDeadline,
} from "../authed-fetch";
import { type AttachOutcome, attachOriginalToPageBook } from "../book-import/page-book-link";
import { landTextOriginal } from "../book-import/text-original";
import { bookKeys, syncKeys } from "../db/hooks/query-keys";
import { getBook } from "../db/queries/books";
import type { Book } from "../db/schema";
import { adoptPart, platformBackend, releaseOriginal } from "../originals";
import type { OriginalsBackend, PartWriter } from "../originals/paths";
import { freeBytes, type StreamedPart } from "../originals/stream";
import { isPageBook } from "../page-books";
import { queryClient } from "../query-client";
import { SYNC_URL } from "./auth-client";
import { isOnline } from "./original-upload";
import { openStreamHasher } from "./part-hash";

export type DownloadFailure =
	| { kind: "offline" }
	| { kind: "network" }
	| { kind: "space"; needed: number; free: number | null }
	| { kind: "mismatch" }
	| { kind: "not-synced" }
	| { kind: "failed" };

/** Every way a download ends without a file; nothing of it is left on the device. */
export class DownloadStop extends Error {
	constructor(readonly failure: DownloadFailure) {
		super(failure.kind);
		this.name = "DownloadStop";
	}
}

const stop = (failure: DownloadFailure) => new DownloadStop(failure);
const cancelled = () => new Error("CANCELLED");

/** Plain http only against a plain-http sync server, which only a local setup runs. */
const allowsHttp = SYNC_URL.startsWith("http://");

const downloadAnswer = z.object({
	url: z.string().refine((value) => {
		try {
			const { protocol } = new URL(value);
			return protocol === "https:" || (allowsHttp && protocol === "http:");
		} catch {
			return false;
		}
	}),
	bytes: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
	sha256: z.string().regex(/^[0-9a-f]{64}$/),
});

type DownloadOptions = {
	signal?: AbortSignal;
	onBytes?: (received: number, total: number) => void;
};

/**
 * "Download" on a book whose file this device lacks: the account's synced
 * copy, or for a buddy-read copy the friend's file, is streamed to a part file,
 * hashed whole off the UI thread, and lands on the book only when it is the
 * book's fingerprint. A text book keeps it as its original, which Upgrade book
 * reads; its text stays as it is. Throws `CANCELLED`,
 * `PAGE_FILES_UNSUPPORTED` or a `DownloadStop`; the book, its place and any
 * file it has are never changed by a stop.
 */
export async function downloadOriginalFile(
	book: Book,
	{ signal, onBytes }: DownloadOptions = {},
): Promise<AttachOutcome> {
	const source = book.sourceSha256;
	if (!source) throw stop({ kind: "not-synced" });
	const backend = platformBackend();
	if (!backend) throw new Error("PAGE_FILES_UNSUPPORTED");
	const current = await getBook(book.id);
	if (!current || current.deleted) return "gone";
	if (current.filePath) {
		// An import or Add the file landed it since this screen read the book: show it.
		void queryClient.invalidateQueries({ queryKey: bookKeys.filePath(book.id), exact: true });
		return "attached";
	}
	if (!(await isOnline())) throw stop({ kind: "offline" });
	const offer = await askForDownload(book.id, signal);
	// The server's copy is of another file than this device knows the book by.
	if (offer.sha256 !== source) throw stop({ kind: "mismatch" });
	const free = await freeBytes();
	if (free !== null && free < offer.bytes) throw stop({ kind: "space", needed: offer.bytes, free });
	if (signal?.aborted) throw cancelled();

	const part = await streamToPart(offer, backend, { signal, onBytes });
	if (signal?.aborted || part.sha256 !== source) {
		await part.discard().catch(() => {});
		if (signal?.aborted) throw cancelled();
		throw stop({ kind: "mismatch" });
	}
	const format = book.originalFormat ?? book.fileFormat;
	const kept = await adoptPart(part, format, backend);
	if (signal?.aborted) {
		kept.done();
		await releaseOriginal(kept.filePath, null, backend).catch(() => {});
		throw cancelled();
	}
	if (isPageBook(book)) return attachOriginalToPageBook(book, kept, format);
	return landTextOriginal(book.id, kept, format, backend);
}

async function askForDownload(
	bookId: string,
	signal: AbortSignal | undefined,
): Promise<z.infer<typeof downloadAnswer>> {
	let res: Response;
	try {
		res = await authedFetch(`/api/sync/originals/download?bookId=${encodeURIComponent(bookId)}`, {
			signal: withDeadline(signal, REQUEST_TIMEOUT_MS),
		});
	} catch (err) {
		if (signal?.aborted) throw cancelled();
		if (err instanceof AuthedFetchError && err.status === 404) {
			void queryClient.invalidateQueries({ queryKey: syncKeys.syncedFiles });
			throw stop({ kind: "not-synced" });
		}
		throw await networkOr(isBrokenConnection(err) ? "network" : "failed");
	}
	let parsed: ReturnType<typeof downloadAnswer.safeParse>;
	try {
		parsed = downloadAnswer.safeParse(await res.json());
	} catch {
		if (signal?.aborted) throw cancelled();
		throw stop({ kind: "failed" });
	}
	if (!parsed.success) throw stop({ kind: "failed" });
	return parsed.data;
}

const isTimeout = (err: unknown) => (err as { name?: unknown } | null)?.name === "TimeoutError";
const isBrokenConnection = (err: unknown) => err instanceof TypeError || isTimeout(err);

/** A body that sends no byte for this long has stalled; the download counts as a broken connection. */
export const STALL_TIMEOUT_MS = 60_000;

/** A request that broke off while the device lost its connection says offline. */
async function networkOr(kind: "network" | "failed"): Promise<DownloadStop> {
	if (kind === "network" && !(await isOnline())) return stop({ kind: "offline" });
	return stop({ kind });
}

/**
 * Plain fetch, never `authedFetch`: the URL is signed for the store, must not
 * reach a log, and the store must not see the account's token.
 */
async function streamToPart(
	offer: z.infer<typeof downloadAnswer>,
	backend: OriginalsBackend,
	{ signal, onBytes }: DownloadOptions,
): Promise<StreamedPart> {
	const writer = await backend.begin();
	const hasher = await openStreamHasher();
	const stopHashing = () => hasher.close();
	signal?.addEventListener("abort", stopHashing, { once: true });
	const stall = new AbortController();
	let stallTimer: ReturnType<typeof setTimeout> | undefined;
	const armStall = () => {
		clearTimeout(stallTimer);
		stallTimer = setTimeout(
			() => stall.abort(new DOMException("stalled", "TimeoutError")),
			STALL_TIMEOUT_MS,
		);
	};
	const fetchSignal = signal ? anySignal([signal, stall.signal]) : stall.signal;
	let received = 0;
	try {
		let res: Response;
		armStall();
		try {
			res = await fetch(offer.url, { signal: fetchSignal, credentials: "omit", cache: "no-store" });
		} catch (err) {
			throw isBrokenConnection(err) ? await networkOr("network") : err;
		}
		if (!res.ok || !res.body) {
			await res.body?.cancel().catch(() => {});
			throw stop({ kind: res.status >= 500 ? "network" : "failed" });
		}
		const reader = res.body.getReader();
		try {
			for (;;) {
				let chunk: ReadableStreamReadResult<Uint8Array>;
				armStall();
				try {
					chunk = await reader.read();
				} catch (err) {
					throw isBrokenConnection(err) ? await networkOr("network") : err;
				}
				if (chunk.done) break;
				received += chunk.value.byteLength;
				if (received > offer.bytes) throw stop({ kind: "mismatch" });
				await writeChunk(writer, chunk.value, offer.bytes);
				// After the write: the hasher takes the bytes over.
				await hasher.update(chunk.value);
				onBytes?.(received, offer.bytes);
			}
		} finally {
			await reader.cancel().catch(() => {});
		}
		clearTimeout(stallTimer);
		if (received < offer.bytes) throw await networkOr("network");
		const sha256 = await hasher.digest();
		return {
			sha256,
			size: received,
			commit: (name) => writer.commit(name),
			discard: () => writer.abort(),
		};
	} catch (err) {
		await writer.abort().catch(() => {});
		if (signal?.aborted) throw cancelled();
		if (err instanceof DownloadStop) throw err;
		throw stop({ kind: "failed" });
	} finally {
		clearTimeout(stallTimer);
		signal?.removeEventListener("abort", stopHashing);
		hasher.close();
	}
}

async function writeChunk(writer: PartWriter, chunk: Uint8Array, needed: number): Promise<void> {
	try {
		await writer.append(chunk);
	} catch (err) {
		if (isDiskFull(err)) throw stop({ kind: "space", needed, free: await freeBytes() });
		throw err;
	}
}

function isDiskFull(err: unknown): boolean {
	if (err instanceof DOMException && err.name === "QuotaExceededError") return true;
	return err instanceof Error && /ENOSPC|no space left|not enough space|quota/i.test(err.message);
}
