import { inflateStream, maxDeflated } from "@lesefluss/book-import/utils/zip";
import { DICTIONARY_LIMITS, DictionaryError, refuse } from "./errors";

/** A random-access gzip (dictzip): independently inflatable chunks of `chunkLength` bytes. */
export type Dictzip = {
	chunkLength: number;
	/** Where each chunk's deflate data starts in the file; one more entry marks the end of the last. */
	chunkStarts: number[];
	inflatedSize: number;
};

export type RangeSource = {
	size: number;
	read(offset: number, length: number): Promise<Uint8Array>;
};

const GZIP_FLAGS = { hcrc: 0x02, extra: 0x04, name: 0x08, comment: 0x10 };
const TRAILER_BYTES = 8;
/** Enough for any gzip header: the extra field is at most 64 KiB, names past this are not dictzip. */
export const DICTZIP_HEAD_BYTES = 128 * 1024;

export function isGzip(head: Uint8Array): boolean {
	return head[0] === 0x1f && head[1] === 0x8b;
}

/**
 * dictd's dictzip flushes every chunk and writes the stream's empty final block
 * (`03 00`) after the last one, outside the table; a few bytes of slack allow for that.
 */
const MAX_TAIL_BYTES = 16;

/**
 * The chunk table of a `.dict.dz`, checked against the file it came from: the
 * chunks must fill the file up to that final block and inflate to the size its trailer gives.
 * Null for a plain gzip without the table, which has to be inflated whole.
 */
export function parseDictzip(
	head: Uint8Array,
	fileSize: number,
	trailer: Uint8Array,
): Dictzip | null {
	if (!isGzip(head) || head[2] !== 8 || head.byteLength < 10) refuse("DEFINITIONS_DAMAGED");
	const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
	const flags = head[3] ?? 0;
	if ((flags & GZIP_FLAGS.extra) === 0) return null;
	if (head.byteLength < 12) refuse("DEFINITIONS_DAMAGED");
	const extraLength = view.getUint16(10, true);
	let pos = 12;
	const extraEnd = pos + extraLength;
	if (extraEnd > head.byteLength) refuse("DEFINITIONS_DAMAGED");

	let table: { chunkLength: number; sizes: number[] } | null = null;
	while (pos + 4 <= extraEnd) {
		const length = view.getUint16(pos + 2, true);
		const isRandomAccess = head[pos] === 0x52 && head[pos + 1] === 0x41;
		const body = pos + 4;
		if (body + length > extraEnd) refuse("DEFINITIONS_DAMAGED");
		if (isRandomAccess && table === null) {
			if (length < 6 || view.getUint16(body, true) !== 1) refuse("DEFINITIONS_DAMAGED");
			const chunkLength = view.getUint16(body + 2, true);
			const count = view.getUint16(body + 4, true);
			if (chunkLength === 0 || count === 0 || length !== 6 + 2 * count)
				refuse("DEFINITIONS_DAMAGED");
			const sizes: number[] = [];
			for (let i = 0; i < count; i++) sizes.push(view.getUint16(body + 6 + 2 * i, true));
			table = { chunkLength, sizes };
		}
		pos = body + length;
	}
	if (table === null) return null;

	pos = extraEnd;
	for (const flag of [GZIP_FLAGS.name, GZIP_FLAGS.comment]) {
		if ((flags & flag) === 0) continue;
		const end = head.indexOf(0, pos);
		if (end < 0) refuse("DEFINITIONS_DAMAGED");
		pos = end + 1;
	}
	if (flags & GZIP_FLAGS.hcrc) pos += 2;

	const chunkStarts = [pos];
	for (const size of table.sizes) {
		if (size === 0 || size > maxDeflated(table.chunkLength)) refuse("DEFINITIONS_DAMAGED");
		chunkStarts.push((chunkStarts.at(-1) ?? 0) + size);
	}
	const tail = fileSize - TRAILER_BYTES - (chunkStarts.at(-1) ?? 0);
	if (tail < 0 || tail > MAX_TAIL_BYTES || trailer.byteLength !== TRAILER_BYTES)
		refuse("DEFINITIONS_DAMAGED");
	const inflatedSize = new DataView(trailer.buffer, trailer.byteOffset, 8).getUint32(4, true);
	if (inflatedSize > DICTIONARY_LIMITS.dictzipInflatedBytes) refuse("TOO_LARGE");
	if (Math.ceil(inflatedSize / table.chunkLength) !== table.sizes.length)
		refuse("DEFINITIONS_DAMAGED");
	return { chunkLength: table.chunkLength, chunkStarts, inflatedSize };
}

const FINAL_EMPTY_BLOCK = new Uint8Array([0x03, 0x00]);

/** Inflate raw deflate data to exactly `expected` bytes; anything else is damage. */
async function inflateExactly(compressed: Uint8Array, expected: number): Promise<Uint8Array> {
	const reader = inflateStream(
		new Blob([compressed as Uint8Array<ArrayBuffer>]).stream(),
		"deflate-raw",
	).getReader();
	const out = new Uint8Array(expected);
	let length = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			if (length + value.byteLength > expected) throw new DictionaryError("DEFINITIONS_DAMAGED");
			out.set(value, length);
			length += value.byteLength;
		}
	} finally {
		void reader.cancel().catch(() => undefined);
	}
	if (length !== expected) throw new DictionaryError("DEFINITIONS_DAMAGED");
	return out;
}

const withFinalBlock = (bytes: Uint8Array) => {
	const out = new Uint8Array(bytes.byteLength + FINAL_EMPTY_BLOCK.byteLength);
	out.set(bytes);
	out.set(FINAL_EMPTY_BLOCK, bytes.byteLength);
	return out;
};

/**
 * Reads definitions out of a `.dict.dz` by its chunks. dictzip ends every chunk
 * but the last with a full flush and no final block, so one has to be appended
 * before a decoder accepts it; a chunk that already ends with one inflates as it is.
 */
export function dictzipReader(source: RangeSource, dz: Dictzip) {
	const cache = new Map<number, Uint8Array>();
	const chunkSize = (index: number) =>
		Math.min(dz.chunkLength, dz.inflatedSize - index * dz.chunkLength);

	async function chunk(index: number): Promise<Uint8Array> {
		const hit = cache.get(index);
		if (hit) return hit;
		const start = dz.chunkStarts[index];
		const end = dz.chunkStarts[index + 1];
		if (start === undefined || end === undefined) throw new DictionaryError("OUTSIDE_DEFINITIONS");
		const compressed = await source.read(start, end - start);
		const isLast = index === dz.chunkStarts.length - 2;
		const attempts = isLast
			? [compressed, withFinalBlock(compressed)]
			: [withFinalBlock(compressed), compressed];
		let inflated: Uint8Array | null = null;
		for (const attempt of attempts) {
			inflated = await inflateExactly(attempt, chunkSize(index)).catch(() => null);
			if (inflated) break;
		}
		if (!inflated) throw new DictionaryError("DEFINITIONS_DAMAGED");
		if (cache.size >= 4) cache.delete(cache.keys().next().value as number);
		cache.set(index, inflated);
		return inflated;
	}

	return {
		size: dz.inflatedSize,
		async read(offset: number, length: number): Promise<Uint8Array> {
			if (length > DICTIONARY_LIMITS.entryBytes) throw new DictionaryError("ENTRY_TOO_LARGE");
			if (offset + length > dz.inflatedSize) throw new DictionaryError("OUTSIDE_DEFINITIONS");
			const out = new Uint8Array(length);
			let filled = 0;
			while (filled < length) {
				const at = offset + filled;
				const index = Math.floor(at / dz.chunkLength);
				const bytes = await chunk(index);
				const from = at - index * dz.chunkLength;
				const take = Math.min(bytes.byteLength - from, length - filled);
				out.set(bytes.subarray(from, from + take), filled);
				filled += take;
			}
			return out;
		},
	};
}
