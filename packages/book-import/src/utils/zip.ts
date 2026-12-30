import type { PdfByteSource } from "../pdf/range";
import { ImportLimitError } from "./import-limits";

/**
 * A zip archive read through its central directory, range by range: opening one
 * reads the tail and the directory, an entry reads only its own bytes. Every
 * size is the archive's own claim, so each read is bounded again by what it
 * actually returns.
 */

export type ZipEntry = {
	/** As stored, with `\` turned into `/`. */
	name: string;
	method: number;
	isEncrypted: boolean;
	compressedSize: number;
	size: number;
	localHeaderOffset: number;
};

export const ZIP_LIMITS = Object.freeze({
	entries: 10_000,
	centralDirectoryBytes: 16 * 1024 * 1024,
	/** What one entry may inflate to; past it the entry is refused unread. */
	entryBytes: 64 * 1024 * 1024,
	/** A declared inflated size this many times the stored size is a zip bomb, not a picture. */
	ratio: 100,
});

const EOCD_SIGNATURE = 0x06054b50;
const ZIP64_LOCATOR_SIGNATURE = 0x07064b50;
const ZIP64_EOCD_SIGNATURE = 0x06064b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const EOCD_BYTES = 22;
const MAX_COMMENT = 0xffff;
const ZIP64_LOCATOR_BYTES = 20;
const ZIP64_EOCD_BYTES = 56;
const LOCAL_HEADER_BYTES = 30;
const CENTRAL_HEADER_BYTES = 46;
const U16_MAX = 0xffff;
const U32_MAX = 0xffffffff;
const METHOD_STORED = 0;
const METHOD_DEFLATE = 8;
/** AES (WinZip) marks an encrypted entry by method instead of by flag. */
const METHOD_AES = 99;

const INFLATE_SLICE_BYTES = 16 * 1024;

const damaged = () => new Error("COMIC_DAMAGED");

async function readExact(source: PdfByteSource, offset: number, length: number) {
	if (offset < 0 || length < 0 || offset + length > source.size) throw damaged();
	const bytes = await source.read(offset, length);
	if (bytes.byteLength !== length) throw damaged();
	return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

const u64 = (view: DataView, at: number) => {
	const value = view.getBigUint64(at, true);
	if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw damaged();
	return Number(value);
};

type Directory = { offset: number; size: number; count: number };

/** RAR and 7z, the archives a renamed CBR or CB7 really is. */
const FOREIGN_ARCHIVES = ["Rar!", "7z\xbc\xaf"];

async function findDirectory(source: PdfByteSource): Promise<Directory> {
	if (source.size < EOCD_BYTES) throw damaged();
	const magic = String.fromCharCode(...(await source.read(0, 4)));
	if (FOREIGN_ARCHIVES.includes(magic)) throw new Error("COMIC_UNSUPPORTED");
	const tailLength = Math.min(source.size, EOCD_BYTES + MAX_COMMENT);
	const tailStart = source.size - tailLength;
	const tail = await readExact(source, tailStart, tailLength);
	let at = -1;
	for (let i = tailLength - EOCD_BYTES; i >= 0; i--) {
		if (tail.getUint32(i, true) === EOCD_SIGNATURE) {
			at = i;
			break;
		}
	}
	if (at < 0) throw damaged();
	if (tail.getUint16(at + 4, true) !== 0 || tail.getUint16(at + 6, true) !== 0)
		throw new Error("COMIC_UNSUPPORTED");
	const count = tail.getUint16(at + 10, true);
	const size = tail.getUint32(at + 12, true);
	const offset = tail.getUint32(at + 16, true);
	if (count !== U16_MAX && size !== U32_MAX && offset !== U32_MAX) return { offset, size, count };

	const locatorAt = tailStart + at - ZIP64_LOCATOR_BYTES;
	const locator = await readExact(source, locatorAt, ZIP64_LOCATOR_BYTES);
	if (locator.getUint32(0, true) !== ZIP64_LOCATOR_SIGNATURE) throw damaged();
	const record = await readExact(source, u64(locator, 8), ZIP64_EOCD_BYTES);
	if (record.getUint32(0, true) !== ZIP64_EOCD_SIGNATURE) throw damaged();
	return { count: u64(record, 32), size: u64(record, 40), offset: u64(record, 48) };
}

/** The archive's entries in directory order. Throws `COMIC_DAMAGED`, `COMIC_UNSUPPORTED` or `IMPORT_TOO_LARGE`. */
export async function readZipDirectory(source: PdfByteSource): Promise<ZipEntry[]> {
	const directory = await findDirectory(source);
	if (directory.count > ZIP_LIMITS.entries || directory.size > ZIP_LIMITS.centralDirectoryBytes)
		throw new ImportLimitError("IMPORT_TOO_LARGE");
	const view = await readExact(source, directory.offset, directory.size);
	const names = new TextDecoder();
	const entries: ZipEntry[] = [];
	let at = 0;
	while (entries.length < directory.count) {
		if (at + CENTRAL_HEADER_BYTES > view.byteLength) throw damaged();
		if (view.getUint32(at, true) !== CENTRAL_SIGNATURE) throw damaged();
		const flags = view.getUint16(at + 8, true);
		const method = view.getUint16(at + 10, true);
		let compressedSize = view.getUint32(at + 20, true);
		let size = view.getUint32(at + 24, true);
		const nameLength = view.getUint16(at + 28, true);
		const extraLength = view.getUint16(at + 30, true);
		const commentLength = view.getUint16(at + 32, true);
		let localHeaderOffset = view.getUint32(at + 42, true);
		const nameAt = at + CENTRAL_HEADER_BYTES;
		const extraAt = nameAt + nameLength;
		const next = extraAt + extraLength + commentLength;
		if (next > view.byteLength) throw damaged();
		const name = names.decode(new Uint8Array(view.buffer, view.byteOffset + nameAt, nameLength));
		for (let x = extraAt; x + 4 <= extraAt + extraLength; ) {
			const id = view.getUint16(x, true);
			const fieldLength = view.getUint16(x + 2, true);
			const fieldEnd = x + 4 + fieldLength;
			if (fieldEnd > extraAt + extraLength) throw damaged();
			if (id === 1) {
				let field = x + 4;
				const take = () => {
					if (field + 8 > fieldEnd) throw damaged();
					const value = u64(view, field);
					field += 8;
					return value;
				};
				if (size === U32_MAX) size = take();
				if (compressedSize === U32_MAX) compressedSize = take();
				if (localHeaderOffset === U32_MAX) localHeaderOffset = take();
			}
			x = fieldEnd;
		}
		entries.push({
			name: name.replace(/\\/g, "/"),
			method,
			isEncrypted: (flags & 1) !== 0 || method === METHOD_AES,
			compressedSize,
			size,
			localHeaderOffset,
		});
		at = next;
	}
	return entries;
}

/**
 * Why an entry may not be read, before a byte of it is: `COMIC_ENCRYPTED`,
 * `COMIC_UNSUPPORTED` for a method other than stored or deflate, and
 * `IMPORT_TOO_LARGE` past the entry cap or the inflation ratio.
 */
export function entryIssue(
	entry: ZipEntry,
	maxRatio: number = ZIP_LIMITS.ratio,
	maxBytes: number = ZIP_LIMITS.entryBytes,
): string | null {
	if (entry.isEncrypted) return "COMIC_ENCRYPTED";
	if (entry.method !== METHOD_STORED && entry.method !== METHOD_DEFLATE) return "COMIC_UNSUPPORTED";
	if (entry.size > maxBytes) return "IMPORT_TOO_LARGE";
	if (entry.method === METHOD_STORED && entry.compressedSize !== entry.size) return "COMIC_DAMAGED";
	if (entry.compressedSize > maxDeflated(entry.size)) return "COMIC_DAMAGED";
	if (entry.size > Math.max(1, entry.compressedSize) * maxRatio) return "IMPORT_TOO_LARGE";
	return null;
}

/** zlib's conservative deflateBound: real encoders split stored blocks well below 64 KiB. */
export const maxDeflated = (size: number) =>
	size + Math.floor((size + 7) / 8) + Math.floor((size + 63) / 64) + 5;

function assertReadable(entry: ZipEntry, maxRatio?: number, maxBytes?: number): void {
	const issue = entryIssue(entry, maxRatio, maxBytes);
	if (issue === "IMPORT_TOO_LARGE") throw new ImportLimitError(issue);
	if (issue) throw new Error(issue);
}

async function dataOffset(source: PdfByteSource, entry: ZipEntry): Promise<number> {
	const local = await readExact(source, entry.localHeaderOffset, LOCAL_HEADER_BYTES);
	if (local.getUint32(0, true) !== LOCAL_SIGNATURE) throw damaged();
	if ((local.getUint16(6, true) & 1) !== 0) throw new Error("COMIC_ENCRYPTED");
	const offset =
		entry.localHeaderOffset +
		LOCAL_HEADER_BYTES +
		local.getUint16(26, true) +
		local.getUint16(28, true);
	if (offset + entry.compressedSize > source.size) throw damaged();
	return offset;
}

/**
 * Inflate raw deflate data, stopping at `limit` bytes. `whole` asks for the
 * complete entry: more than `limit` is then a lie about its size, and an early
 * end is damage. Otherwise the bytes inflated so far are the answer.
 */
async function inflate(compressed: Uint8Array, limit: number, whole: boolean): Promise<Uint8Array> {
	// Fed in slices: a decoder may inflate a whole chunk at once, so one chunk caps how far a bomb gets past `limit`.
	let fed = 0;
	const input = new ReadableStream<BufferSource>({
		pull(controller) {
			if (fed >= compressed.byteLength) return controller.close();
			const slice = compressed.subarray(fed, fed + INFLATE_SLICE_BYTES);
			fed += slice.byteLength;
			controller.enqueue(slice as Uint8Array<ArrayBuffer>);
		},
	});
	const reader = input.pipeThrough(new DecompressionStream("deflate-raw")).getReader();
	const out = new Uint8Array(limit);
	let length = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			if (length + value.byteLength > limit) {
				if (whole) throw new ImportLimitError("IMPORT_TOO_LARGE");
				out.set(value.subarray(0, limit - length), length);
				length = limit;
				break;
			}
			out.set(value, length);
			length += value.byteLength;
		}
	} catch (err) {
		if (err instanceof ImportLimitError) throw err;
		if (whole) throw damaged();
	} finally {
		void reader.cancel().catch(() => undefined);
	}
	if (whole && length !== limit) throw damaged();
	return out.subarray(0, length);
}

/**
 * The whole inflated entry, never more than it declared. `maxRatio` replaces
 * the picture-sized inflation ratio for a caller that bounds the size itself;
 * `maxBytes` replaces the per-entry cap.
 */
export async function readZipEntry(
	source: PdfByteSource,
	entry: ZipEntry,
	maxRatio?: number,
	maxBytes?: number,
): Promise<Uint8Array> {
	assertReadable(entry, maxRatio, maxBytes);
	const offset = await dataOffset(source, entry);
	const stored = await source.read(offset, entry.compressedSize);
	if (stored.byteLength !== entry.compressedSize) throw damaged();
	return entry.method === METHOD_STORED ? stored : inflate(stored, entry.size, true);
}

/** At most the first `length` inflated bytes of an entry, for its header. */
export async function readZipEntryHead(
	source: PdfByteSource,
	entry: ZipEntry,
	length: number,
): Promise<Uint8Array> {
	assertReadable(entry);
	const offset = await dataOffset(source, entry);
	const want = Math.min(length, entry.size);
	if (entry.method === METHOD_STORED) {
		const head = await source.read(offset, want);
		if (head.byteLength !== want) throw damaged();
		return head;
	}
	// Pictures barely deflate, so as many stored bytes inflate to about as many.
	const stored = await source.read(offset, Math.min(entry.compressedSize, want));
	return inflate(stored, want, false);
}

/**
 * `input` inflated, fed to the decoder in small slices: a decoder may inflate a
 * whole chunk at once and queue it all, whatever the reader asks for, so the
 * slice bounds how much one step of a bomb can put in memory before a cap sees it.
 */
export function inflateStream(
	input: ReadableStream<Uint8Array>,
	format: "gzip" | "deflate-raw",
): ReadableStream<Uint8Array> {
	const slices = new TransformStream<Uint8Array, Uint8Array<ArrayBuffer>>({
		transform(chunk, controller) {
			for (let at = 0; at < chunk.byteLength; at += INFLATE_SLICE_BYTES) {
				controller.enqueue(chunk.subarray(at, at + INFLATE_SLICE_BYTES) as Uint8Array<ArrayBuffer>);
			}
		},
	});
	return input.pipeThrough(slices).pipeThrough(new DecompressionStream(format));
}

const STREAM_READ_BYTES = 1024 * 1024;

/**
 * An entry too large to hold in memory, inflated range by range. It yields
 * exactly the size the entry declared, at most `maxBytes`; a stream that runs
 * past it or ends early is damage.
 */
export async function* streamZipEntry(
	source: PdfByteSource,
	entry: ZipEntry,
	maxBytes: number,
): AsyncGenerator<Uint8Array> {
	assertReadable(entry, undefined, maxBytes);
	const offset = await dataOffset(source, entry);
	let read = 0;
	const stored = new ReadableStream<Uint8Array<ArrayBuffer>>({
		async pull(controller) {
			if (read >= entry.compressedSize) return controller.close();
			const length = Math.min(STREAM_READ_BYTES, entry.compressedSize - read);
			const bytes = await source.read(offset + read, length);
			if (bytes.byteLength !== length) return controller.error(damaged());
			read += length;
			controller.enqueue(bytes as Uint8Array<ArrayBuffer>);
		},
	});
	const reader = (
		entry.method === METHOD_STORED ? stored : inflateStream(stored, "deflate-raw")
	).getReader();
	let length = 0;
	try {
		for (;;) {
			let next: ReadableStreamReadResult<Uint8Array>;
			try {
				next = await reader.read();
			} catch {
				throw damaged();
			}
			if (next.done) break;
			length += next.value.byteLength;
			if (length > entry.size) throw damaged();
			yield next.value;
		}
	} finally {
		void reader.cancel().catch(() => undefined);
	}
	if (length !== entry.size) throw damaged();
}

/** The codes a reader of some other kind of archive refuses with, in place of the comic ones. */
export type ZipErrorCodes = { damaged: string; encrypted: string; unsupported: string };

/**
 * Runs `read` with this reader's errors renamed to the caller's codes, so a
 * damaged book archive is not reported as a damaged comic.
 */
export async function withZipErrors<T>(codes: ZipErrorCodes, read: () => Promise<T>): Promise<T> {
	try {
		return await read();
	} catch (err) {
		const code = err instanceof Error ? err.message : "";
		if (code === "COMIC_DAMAGED") throw new Error(codes.damaged);
		if (code === "COMIC_ENCRYPTED") throw new Error(codes.encrypted);
		if (code === "COMIC_UNSUPPORTED") throw new Error(codes.unsupported);
		throw err;
	}
}
