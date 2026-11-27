import { crc32 } from "./zip";

/**
 * Reads a zip from a Blob without loading the whole archive: the central
 * directory first, then one entry at a time by offset. Covers what `ZipWriter`
 * writes plus what common tools write when a backup is re-zipped (data
 * descriptors, ZIP64 sizes); stored and deflated entries only.
 */

export class ZipReadError extends Error {}

/** The archive may be fine; this WebView cannot inflate it. */
export class ZipUnsupportedError extends ZipReadError {}

export type ZipEntry = {
	name: string;
	method: number;
	crc: number;
	compressedSize: number;
	size: number;
	offset: number;
};

const EOCD = 0x06054b50;
const ZIP64_LOCATOR = 0x07064b50;
const ZIP64_END = 0x06064b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const MAX_32 = 0xffffffff;
const MAX_16 = 0xffff;
const STORE = 0;
const DEFLATE = 8;
// EOCD is 22 bytes plus a comment of at most 64 KB.
const EOCD_SEARCH = 22 + MAX_16;
// Far above any book or data file a backup holds; an entry claiming more is not one of ours.
export const MAX_ENTRY_BYTES = 512 * 1024 * 1024;

const decoder = new TextDecoder();

async function bytesAt(blob: Blob, start: number, length: number): Promise<DataView> {
	if (start < 0 || start + length > blob.size) throw new ZipReadError("Not a valid zip file.");
	return new DataView(await blob.slice(start, start + length).arrayBuffer());
}

function findEocd(tail: DataView): number {
	for (let i = tail.byteLength - 22; i >= 0; i--) {
		if (tail.getUint32(i, true) === EOCD) return i;
	}
	throw new ZipReadError("Not a valid zip file.");
}

const big = (view: DataView, at: number) => Number(view.getBigUint64(at, true));

export async function readZipEntries(blob: Blob): Promise<Map<string, ZipEntry>> {
	const tailStart = Math.max(0, blob.size - EOCD_SEARCH);
	const tail = await bytesAt(blob, tailStart, blob.size - tailStart);
	const eocdAt = findEocd(tail);
	let count = tail.getUint16(eocdAt + 10, true);
	let centralSize = tail.getUint32(eocdAt + 12, true);
	let centralStart = tail.getUint32(eocdAt + 16, true);

	if (count === MAX_16 || centralSize === MAX_32 || centralStart === MAX_32) {
		const locatorAt = tailStart + eocdAt - 20;
		const locator = await bytesAt(blob, locatorAt, 20);
		if (locator.getUint32(0, true) !== ZIP64_LOCATOR)
			throw new ZipReadError("Not a valid zip file.");
		const end64 = await bytesAt(blob, big(locator, 8), 56);
		if (end64.getUint32(0, true) !== ZIP64_END) throw new ZipReadError("Not a valid zip file.");
		count = big(end64, 32);
		centralSize = big(end64, 40);
		centralStart = big(end64, 48);
	}

	const central = await bytesAt(blob, centralStart, centralSize);
	const entries = new Map<string, ZipEntry>();
	let at = 0;
	for (let i = 0; i < count; i++) {
		if (at + 46 > central.byteLength || central.getUint32(at, true) !== CENTRAL) {
			throw new ZipReadError("Not a valid zip file.");
		}
		const nameLength = central.getUint16(at + 28, true);
		const extraLength = central.getUint16(at + 30, true);
		const commentLength = central.getUint16(at + 32, true);
		const entry: ZipEntry = {
			name: decoder.decode(
				new Uint8Array(central.buffer, central.byteOffset + at + 46, nameLength),
			),
			method: central.getUint16(at + 10, true),
			crc: central.getUint32(at + 16, true),
			compressedSize: central.getUint32(at + 20, true),
			size: central.getUint32(at + 24, true),
			offset: central.getUint32(at + 42, true),
		};
		readZip64Extra(central, at + 46 + nameLength, extraLength, entry);
		entries.set(entry.name, entry);
		at += 46 + nameLength + extraLength + commentLength;
	}
	return entries;
}

/** Fields at MAX_32 in the record are in the ZIP64 extra, in this fixed order. */
function readZip64Extra(view: DataView, start: number, length: number, entry: ZipEntry): void {
	let at = start;
	while (at + 4 <= start + length) {
		const id = view.getUint16(at, true);
		const size = view.getUint16(at + 2, true);
		if (id === 0x0001) {
			let field = at + 4;
			if (entry.size === MAX_32) {
				entry.size = big(view, field);
				field += 8;
			}
			if (entry.compressedSize === MAX_32) {
				entry.compressedSize = big(view, field);
				field += 8;
			}
			if (entry.offset === MAX_32) entry.offset = big(view, field);
			return;
		}
		at += 4 + size;
	}
}

/** Stops at `limit` bytes, so an entry cannot inflate past the size it declares. */
async function inflateRaw(data: Blob, limit: number, name: string): Promise<Uint8Array> {
	let stream: DecompressionStream;
	try {
		stream = new DecompressionStream("deflate-raw");
	} catch {
		throw new ZipUnsupportedError(
			"This device cannot read compressed backups. Update the app's WebView.",
		);
	}
	const chunks: Uint8Array[] = [];
	let length = 0;
	const reader = data.stream().pipeThrough(stream).getReader();
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			length += value.length;
			if (length > limit) throw new ZipReadError(`Entry larger than it claims: ${name}`);
			chunks.push(value);
		}
	} catch (err) {
		await reader.cancel().catch(() => undefined);
		if (err instanceof ZipReadError) throw err;
		throw new ZipReadError(`Damaged zip entry: ${name}`);
	}
	const out = new Uint8Array(length);
	let at = 0;
	for (const chunk of chunks) {
		out.set(chunk, at);
		at += chunk.length;
	}
	return out;
}

/** Where the entry's data starts, once its local header names it and the data fits the archive. */
async function entryDataStart(blob: Blob, entry: ZipEntry): Promise<number> {
	const local = await bytesAt(blob, entry.offset, 30);
	if (local.getUint32(0, true) !== LOCAL)
		throw new ZipReadError(`Damaged zip entry: ${entry.name}`);
	const nameLength = local.getUint16(26, true);
	// Two central records pointing at one local header would let a tiny zip list many big entries.
	const localName = decoder.decode(await bytesAt(blob, entry.offset + 30, nameLength));
	if (localName !== entry.name) throw new ZipReadError(`Damaged zip entry: ${entry.name}`);
	const dataStart = entry.offset + 30 + nameLength + local.getUint16(28, true);
	if (dataStart + entry.compressedSize > blob.size) {
		throw new ZipReadError(`Damaged zip entry: ${entry.name}`);
	}
	if (entry.size > MAX_ENTRY_BYTES) throw new ZipReadError(`Entry too large: ${entry.name}`);
	return dataStart;
}

export async function readZipEntry(blob: Blob, entry: ZipEntry): Promise<Uint8Array> {
	const dataStart = await entryDataStart(blob, entry);
	const body = blob.slice(dataStart, dataStart + entry.compressedSize);
	let bytes: Uint8Array;
	if (entry.method === STORE) bytes = new Uint8Array(await body.arrayBuffer());
	else if (entry.method === DEFLATE) bytes = await inflateRaw(body, entry.size, entry.name);
	else throw new ZipReadError(`Unsupported compression in ${entry.name}`);
	if (bytes.length !== entry.size || crc32(bytes) !== entry.crc) {
		throw new ZipReadError(`Damaged zip entry: ${entry.name}`);
	}
	return bytes;
}

/**
 * The entry's bytes in pieces, checked as `readZipEntry` checks them; length
 * and CRC fail on the last piece, so a consumer keeps nothing until the end.
 */
export async function* streamZipEntry(
	blob: Blob,
	entry: ZipEntry,
	chunkBytes: number,
): AsyncGenerator<Uint8Array> {
	const dataStart = await entryDataStart(blob, entry);
	const body = blob.slice(dataStart, dataStart + entry.compressedSize);
	let crc = 0;
	let length = 0;
	const take = (chunk: Uint8Array) => {
		length += chunk.length;
		if (length > entry.size) throw new ZipReadError(`Entry larger than it claims: ${entry.name}`);
		crc = crc32(chunk, crc);
		return chunk;
	};
	if (entry.method === STORE) {
		for (let at = 0; at < body.size; at += chunkBytes) {
			yield take(new Uint8Array(await body.slice(at, at + chunkBytes).arrayBuffer()));
		}
	} else if (entry.method === DEFLATE) {
		let stream: DecompressionStream;
		try {
			stream = new DecompressionStream("deflate-raw");
		} catch {
			throw new ZipUnsupportedError(
				"This device cannot read compressed backups. Update the app's WebView.",
			);
		}
		const reader = body.stream().pipeThrough(stream).getReader();
		let done = false;
		try {
			for (;;) {
				let value: Uint8Array | undefined;
				try {
					({ done, value } = await reader.read());
				} catch {
					throw new ZipReadError(`Damaged zip entry: ${entry.name}`);
				}
				if (done || !value) break;
				yield take(value);
			}
		} finally {
			if (!done) await reader.cancel().catch(() => undefined);
		}
	} else {
		throw new ZipReadError(`Unsupported compression in ${entry.name}`);
	}
	if (length !== entry.size || crc !== entry.crc) {
		throw new ZipReadError(`Damaged zip entry: ${entry.name}`);
	}
}
