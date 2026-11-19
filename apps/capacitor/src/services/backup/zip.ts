/**
 * A streaming zip writer: each entry goes to `write` as soon as it is added, so
 * a library of any size never has to sit in memory as one archive. Entries
 * larger than 4 GB are not supported (every entry is held in memory once);
 * archives past 4 GB or 65535 entries get ZIP64 records.
 */

export type ZipChunkWriter = (chunk: Uint8Array) => Promise<void>;

export type CentralEntry = {
	name: Uint8Array;
	crc: number;
	method: number;
	compressedSize: number;
	size: number;
	offset: number;
};

const MAX_32 = 0xffffffff;
const MAX_16 = 0xffff;
const UTF8_NAMES = 0x0800;
const STORE = 0;
const DEFLATE = 8;

const CRC_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		table[n] = c >>> 0;
	}
	return table;
})();

export function crc32(data: Uint8Array): number {
	let crc = MAX_32;
	for (let i = 0; i < data.length; i++) crc = CRC_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
	return (crc ^ MAX_32) >>> 0;
}

async function deflateRaw(data: Uint8Array): Promise<Uint8Array | null> {
	if (typeof CompressionStream === "undefined") return null;
	let stream: CompressionStream;
	try {
		stream = new CompressionStream("deflate-raw");
	} catch {
		// Older WebViews know CompressionStream but not the raw format.
		return null;
	}
	const compressed = new Blob([data as BlobPart]).stream().pipeThrough(stream);
	return new Uint8Array(await new Response(compressed).arrayBuffer());
}

function dosDateTime(date: Date): { time: number; date: number } {
	const year = Math.max(1980, date.getFullYear());
	return {
		time: (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
		date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
	};
}

const encoder = new TextEncoder();

export class ZipWriter {
	private readonly entries: CentralEntry[] = [];
	private offset = 0;
	private readonly stamp: { time: number; date: number };

	constructor(
		private readonly write: ZipChunkWriter,
		modified: Date = new Date(),
	) {
		this.stamp = dosDateTime(modified);
	}

	get bytesWritten(): number {
		return this.offset;
	}

	/** `compress` is worth it for text; images and EPUBs are compressed already. */
	async add(path: string, data: Uint8Array | string, compress = false): Promise<void> {
		const bytes = typeof data === "string" ? encoder.encode(data) : data;
		if (bytes.length >= MAX_32) throw new Error(`Zip entry too large: ${path}`);
		const deflated = compress && bytes.length > 0 ? await deflateRaw(bytes) : null;
		const useDeflate = deflated !== null && deflated.length < bytes.length;
		const body = useDeflate ? deflated : bytes;
		const entry: CentralEntry = {
			name: encoder.encode(path),
			crc: crc32(bytes),
			method: useDeflate ? DEFLATE : STORE,
			compressedSize: body.length,
			size: bytes.length,
			offset: this.offset,
		};

		const header = new Uint8Array(30 + entry.name.length);
		const view = new DataView(header.buffer);
		view.setUint32(0, 0x04034b50, true);
		view.setUint16(4, 20, true);
		view.setUint16(6, UTF8_NAMES, true);
		view.setUint16(8, entry.method, true);
		view.setUint16(10, this.stamp.time, true);
		view.setUint16(12, this.stamp.date, true);
		view.setUint32(14, entry.crc, true);
		view.setUint32(18, entry.compressedSize, true);
		view.setUint32(22, entry.size, true);
		view.setUint16(26, entry.name.length, true);
		view.setUint16(28, 0, true);
		header.set(entry.name, 30);

		await this.emit(header);
		await this.emit(body);
		this.entries.push(entry);
	}

	/** Writes the central directory. The archive is complete once this resolves. */
	async finish(): Promise<number> {
		const centralStart = this.offset;
		for (const entry of this.entries) await this.emit(centralRecord(entry, this.stamp));
		await this.emit(endRecords(this.entries.length, centralStart, this.offset - centralStart));
		return this.offset;
	}

	private async emit(chunk: Uint8Array): Promise<void> {
		await this.write(chunk);
		this.offset += chunk.length;
	}
}

export function centralRecord(
	entry: CentralEntry,
	stamp: { time: number; date: number },
): Uint8Array {
	const zip64Offset = entry.offset >= MAX_32;
	const extra = zip64Offset ? 12 : 0;
	const record = new Uint8Array(46 + entry.name.length + extra);
	const v = new DataView(record.buffer);
	v.setUint32(0, 0x02014b50, true);
	v.setUint16(4, zip64Offset ? 45 : 20, true);
	v.setUint16(6, zip64Offset ? 45 : 20, true);
	v.setUint16(8, UTF8_NAMES, true);
	v.setUint16(10, entry.method, true);
	v.setUint16(12, stamp.time, true);
	v.setUint16(14, stamp.date, true);
	v.setUint32(16, entry.crc, true);
	v.setUint32(20, entry.compressedSize, true);
	v.setUint32(24, entry.size, true);
	v.setUint16(28, entry.name.length, true);
	v.setUint16(30, extra, true);
	v.setUint32(42, zip64Offset ? MAX_32 : entry.offset, true);
	record.set(entry.name, 46);
	if (zip64Offset) {
		const at = 46 + entry.name.length;
		v.setUint16(at, 0x0001, true);
		v.setUint16(at + 2, 8, true);
		v.setBigUint64(at + 4, BigInt(entry.offset), true);
	}
	return record;
}

/**
 * The end of central directory, preceded by the ZIP64 end record and its
 * locator when the entry count or a central directory offset outgrows 16/32 bits.
 */
export function endRecords(count: number, centralStart: number, centralSize: number): Uint8Array {
	const needsZip64 = count >= MAX_16 || centralStart >= MAX_32 || centralSize >= MAX_32;
	const zip64Bytes = needsZip64 ? 56 + 20 : 0;
	const out = new Uint8Array(zip64Bytes + 22);
	const v = new DataView(out.buffer);
	if (needsZip64) {
		const zip64End = centralStart + centralSize;
		v.setUint32(0, 0x06064b50, true);
		v.setBigUint64(4, 44n, true);
		v.setUint16(12, 45, true);
		v.setUint16(14, 45, true);
		v.setBigUint64(24, BigInt(count), true);
		v.setBigUint64(32, BigInt(count), true);
		v.setBigUint64(40, BigInt(centralSize), true);
		v.setBigUint64(48, BigInt(centralStart), true);
		v.setUint32(56, 0x07064b50, true);
		v.setBigUint64(64, BigInt(zip64End), true);
		v.setUint32(72, 1, true);
	}
	const e = zip64Bytes;
	v.setUint32(e, 0x06054b50, true);
	v.setUint16(e + 8, Math.min(count, MAX_16), true);
	v.setUint16(e + 10, Math.min(count, MAX_16), true);
	v.setUint32(e + 12, Math.min(centralSize, MAX_32), true);
	v.setUint32(e + 16, Math.min(centralStart, MAX_32), true);
	return out;
}
