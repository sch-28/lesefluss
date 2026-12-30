import { ZIP_LIMITS } from "@lesefluss/book-import/comic/zip";
import { PAGE_FILE_CAPS, TEXT_IMPORT_MAX_BYTES } from "@lesefluss/core";
import { cachedSource } from "../originals/block-cache";
import { type ByteSource, createSha256 } from "../originals/paths";
import type { BytesAnswer, HashAnswer } from "./connector-http";
import { type StorageFile, type StorageSource, sourceError } from "./storage-source";

export type StreamFormat = "pdf" | "cbz" | "epub";

/** The first bytes read: enough for a file's signature and an EPUB's `mimetype` entry. */
const HEAD_BYTES = 64 * 1024;
/** One request never asks for more; a larger read is split. */
const CHUNK_BYTES = 8 * 1024 * 1024;
const STREAM_BLOCKS = 96;
const STREAM_READ_AHEAD = 12;
/** What a full read may hold back out of order while it waits for the part before it. */
const FINGERPRINT_PENDING_BYTES = 16 * 1024 * 1024;

/**
 * A streamed comic is kept nowhere and read a page at a time, so the device's
 * page-file cap does not bind it: only a size no comic within the per-page
 * limits could reach, so a storage reporting a huge size is still refused.
 */
const STREAMED_COMIC_MAX_BYTES = ZIP_LIMITS.entries * ZIP_LIMITS.entryBytes;

const STREAM_CAPS: Record<StreamFormat, number> = {
	pdf: PAGE_FILE_CAPS.pdf,
	cbz: STREAMED_COMIC_MAX_BYTES,
	epub: TEXT_IMPORT_MAX_BYTES,
};

const FINGERPRINT_MAX_BYTES = Math.max(...Object.values(PAGE_FILE_CAPS), TEXT_IMPORT_MAX_BYTES);

const RANGE = /^bytes (\d+)-(\d+)\/(\d+)$/i;

/**
 * The range a 206 answer says it holds, only when it is exactly the range
 * asked for, of a file of `total` bytes (null: not known yet). A whole file
 * sent instead throws `SOURCE_NO_RANGES`, anything else `SOURCE_BAD_ANSWER`.
 */
function checkedContentRange(
	answer: Pick<BytesAnswer, "status" | "contentRange">,
	offset: number,
	length: number,
	total: number | null,
): { start: number; end: number; size: number } {
	if (answer.status === 200) throw sourceError("SOURCE_NO_RANGES");
	const match = answer.status === 206 ? RANGE.exec(answer.contentRange?.trim() ?? "") : null;
	if (!match) throw sourceError("SOURCE_BAD_ANSWER");
	const [start, end, size] = [match[1], match[2], match[3]].map(Number);
	const expectedEnd = Math.min(offset + length, size) - 1;
	if (
		!Number.isSafeInteger(size) ||
		size <= 0 ||
		(total !== null && size !== total) ||
		start !== offset ||
		end !== expectedEnd
	)
		throw sourceError("SOURCE_BAD_ANSWER");
	return { start, end, size };
}

/**
 * The bytes of a ranged answer, only when they are exactly the range asked
 * for. Neither the status, Content-Range nor the body length is taken on trust.
 */
export function checkedRange(
	answer: BytesAnswer,
	offset: number,
	length: number,
	total: number | null,
): { bytes: Uint8Array; total: number } {
	const { start, end, size } = checkedContentRange(answer, offset, length, total);
	if (answer.overflow || answer.bytes.byteLength !== end - start + 1)
		throw sourceError("SOURCE_BAD_ANSWER");
	return { bytes: answer.bytes, total: size };
}

const SHA256_HEX = /^[0-9a-f]{64}$/;

/** The digest of a whole-file hash answer, only when every byte of the `total` was hashed and no more. */
export function checkedHash(answer: HashAnswer, total: number): string {
	checkedContentRange(answer, 0, total, total);
	if (answer.overflow || answer.bytesRead !== total || !SHA256_HEX.test(answer.sha256 ?? ""))
		throw sourceError("SOURCE_BAD_ANSWER");
	return answer.sha256 as string;
}

/**
 * A file's format by its first bytes; `name` only tells an EPUB packed
 * without its `mimetype` first. "fbz" is a zip whose first entry is an FB2,
 * which is never streamed.
 */
export function sniffFormat(head: Uint8Array, name: string): StreamFormat | "cbr" | "fbz" | null {
	const text = new TextDecoder("latin1").decode(head.subarray(0, 1024));
	if (text.includes("%PDF-")) return "pdf";
	if (text.startsWith("Rar!\x1a\x07")) return "cbr";
	if (!text.startsWith("PK\x03\x04")) return null;
	// An EPUB's first entry is its stored `mimetype` (OCF); a comic has none.
	const isEpub =
		text.slice(30, 38) === "mimetype" && text.slice(38, 80).includes("application/epub+zip");
	if (isEpub || /\.epub$/i.test(name)) return "epub";
	return /\.fb2$/i.test(firstEntryName(head)) ? "fbz" : "cbz";
}

/** The name in a zip's first local file header. */
function firstEntryName(head: Uint8Array): string {
	if (head.byteLength < 30) return "";
	const length = head[26] | (head[27] << 8);
	return new TextDecoder("latin1").decode(head.subarray(30, 30 + length));
}

type Fingerprint = { feed(offset: number, bytes: Uint8Array): void };

/**
 * The file's sha256 once every byte was read: bytes that come in order are
 * hashed at once, later ones wait within a bound. Past it the fingerprint of
 * this open is given up, never guessed.
 */
function fullReadFingerprint(total: number, onDone: (sha256: string) => void): Fingerprint {
	const hasher = createSha256();
	let hashed = 0;
	let pendingBytes = 0;
	let givenUp = false;
	const pending = new Map<number, Uint8Array>();
	const take = (offset: number, bytes: Uint8Array) => {
		const end = offset + bytes.byteLength;
		if (offset > hashed || end <= hashed) return false;
		hasher.update(bytes.subarray(hashed - offset));
		hashed = end;
		return true;
	};
	return {
		feed(offset, bytes) {
			if (givenUp || hashed >= total) return;
			if (!take(offset, bytes)) {
				if (offset <= hashed) return;
				pendingBytes += bytes.byteLength - (pending.get(offset)?.byteLength ?? 0);
				if (pendingBytes > FINGERPRINT_PENDING_BYTES) {
					givenUp = true;
					pending.clear();
					return;
				}
				pending.set(offset, bytes);
				return;
			}
			for (let moved = true; moved && hashed < total; ) {
				moved = false;
				for (const [at, waiting] of pending) {
					if (at > hashed) continue;
					pending.delete(at);
					pendingBytes -= waiting.byteLength;
					if (take(at, waiting)) moved = true;
				}
			}
			if (hashed >= total) {
				pending.clear();
				onDone(hasher.hex());
			}
		},
	};
}

function remoteBytes(
	source: StorageSource,
	file: StorageFile,
	total: number,
	fingerprint: Fingerprint | null,
): ByteSource {
	const readChunk = async (offset: number, length: number, signal?: AbortSignal) => {
		const answer = await source.readBytes(file.href, {
			range: { offset, length },
			maxBytes: length,
			signal,
		});
		const { bytes } = checkedRange(answer, offset, length, total);
		fingerprint?.feed(offset, bytes);
		return bytes;
	};
	return {
		size: total,
		async read(offset, length, signal) {
			if (offset < 0 || length < 0 || offset + length > total) throw new Error("FILE_READ_FAILED");
			if (length <= CHUNK_BYTES)
				return length === 0 ? new Uint8Array(0) : readChunk(offset, length, signal);
			const out = new Uint8Array(length);
			for (let at = 0; at < length; at += CHUNK_BYTES) {
				out.set(await readChunk(offset + at, Math.min(CHUNK_BYTES, length - at), signal), at);
			}
			return out;
		},
	};
}

export type StreamedFile = { format: StreamFormat; bytes: ByteSource };

/**
 * The file's first part: its size, as the ranged answer says it and checked
 * like every later part, and its format. `SOURCE_NO_RANGES` when the storage
 * only sends whole files.
 */
export async function probeFile(
	source: StorageSource,
	file: StorageFile,
	signal?: AbortSignal,
): Promise<{ head: Uint8Array; total: number; format: StreamFormat | "cbr" | "fbz" | null }> {
	const answer = await source.readBytes(file.href, {
		range: { offset: 0, length: HEAD_BYTES },
		maxBytes: HEAD_BYTES,
		signal,
	});
	const { bytes: head, total } = checkedRange(answer, 0, HEAD_BYTES, null);
	return { head, total, format: sniffFormat(head, file.name) };
}

/**
 * A file in the user's storage, read in parts as its pages need them, the
 * next parts fetched ahead. Its first part says its size and format, so a
 * file past the import limit, or one that cannot be read in parts (a CBR, a
 * server that only sends whole files), is refused before anything else is
 * read: `IMPORT_TOO_LARGE`, `STREAM_KEEP_OFFLINE`, `STREAM_TEXT_BOOK` (a
 * zipped FB2), `SOURCE_NO_RANGES`.
 * `onFingerprint` gets the file's sha256 once all of it was read.
 */
export async function openStreamedFile(
	source: StorageSource,
	file: StorageFile,
	{
		onFingerprint,
		readAhead = STREAM_READ_AHEAD,
		signal,
	}: {
		onFingerprint?: (sha256: string) => void;
		/** Blocks fetched past each read; an import that reads a few far-apart parts wants none. */
		readAhead?: number;
		signal?: AbortSignal;
	} = {},
): Promise<StreamedFile> {
	const { head, total, format } = await probeFile(source, file, signal);
	if (format === "cbr") throw new Error("STREAM_KEEP_OFFLINE");
	if (format === "fbz") throw new Error("STREAM_TEXT_BOOK");
	if (!format) throw new Error("FORMAT_UNSUPPORTED");
	if (total > STREAM_CAPS[format]) throw new Error("IMPORT_TOO_LARGE");
	const fingerprint = onFingerprint ? fullReadFingerprint(total, onFingerprint) : null;
	fingerprint?.feed(0, head);
	return {
		format,
		bytes: cachedSource(remoteBytes(source, file, total, fingerprint), {
			maxBlocks: STREAM_BLOCKS,
			readAhead,
		}),
	};
}

/**
 * The sha256 of a file in the user's storage: one ranged GET hashed where it
 * is read when the source can, else read in order in ranged parts here.
 * `SOURCE_NO_RANGES` when the storage only sends whole files, and
 * `IMPORT_TOO_LARGE` for a size past every import limit, so a storage that
 * reports a huge size can't keep the check reading forever.
 */
export async function fingerprintRemoteFile(
	source: StorageSource,
	file: StorageFile,
	{
		signal,
		onBytes,
	}: { signal?: AbortSignal; onBytes?: (read: number, total: number) => void } = {},
): Promise<{ sha256: string; total: number; format: StreamFormat | "cbr" | "fbz" | null }> {
	const { head, total, format } = await probeFile(source, file, signal);
	if (total > FINGERPRINT_MAX_BYTES) throw new Error("IMPORT_TOO_LARGE");
	if (source.hashFile) {
		// Hashed where it is read: megabytes per chunk through the bridge stalled scrolling (LESE-425).
		const answer = await source.hashFile(file.href, {
			total,
			signal,
			onBytes: onBytes && ((read) => onBytes(read, total)),
		});
		return { sha256: checkedHash(answer, total), total, format };
	}
	const hasher = createSha256();
	hasher.update(head);
	let read = head.byteLength;
	onBytes?.(read, total);
	while (read < total) {
		if (signal?.aborted) throw new Error("CANCELLED");
		const length = Math.min(CHUNK_BYTES, total - read);
		const answer = await source.readBytes(file.href, {
			range: { offset: read, length },
			maxBytes: length,
			signal,
		});
		hasher.update(checkedRange(answer, read, length, total).bytes);
		read += length;
		onBytes?.(read, total);
	}
	return { sha256: hasher.hex(), total, format };
}
