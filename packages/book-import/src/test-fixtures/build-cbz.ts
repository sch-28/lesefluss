/**
 * Small zip archives for comic tests, written by hand so a test can also make
 * the broken and hostile ones no zip tool would: lying sizes, encrypted flags,
 * forced Zip64 records. CRCs are left 0; the comic reader does not check them.
 */

export type CbzFixtureEntry = {
	name: string;
	data: Uint8Array;
	deflate?: boolean;
	/** General-purpose flags as written to both headers; bit 0 marks encryption. */
	flags?: number;
	method?: number;
	/** The inflated size both headers claim, in place of the real one. */
	declaredSize?: number;
	/** The stored size the central directory claims, in place of the real one. */
	declaredCompressedSize?: number;
};

export type CbzFixture = { entries: CbzFixtureEntry[]; zip64?: boolean };

const encoder = new TextEncoder();

async function deflateRaw(data: Uint8Array): Promise<Uint8Array> {
	const stream = new ReadableStream<BufferSource>({
		start(controller) {
			controller.enqueue(data as Uint8Array<ArrayBuffer>);
			controller.close();
		},
	}).pipeThrough(new CompressionStream("deflate-raw"));
	return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function buildCbz({ entries, zip64 = false }: CbzFixture): Promise<ArrayBuffer> {
	const parts: Uint8Array[] = [];
	const central: Uint8Array[] = [];
	let offset = 0;
	for (const entry of entries) {
		const name = encoder.encode(entry.name);
		const stored = entry.deflate ? await deflateRaw(entry.data) : entry.data;
		const method = entry.method ?? (entry.deflate ? 8 : 0);
		const size = entry.declaredSize ?? entry.data.byteLength;
		const flags = entry.flags ?? 0;

		const local = new DataView(new ArrayBuffer(30));
		local.setUint32(0, 0x04034b50, true);
		local.setUint16(4, 20, true);
		local.setUint16(6, flags, true);
		local.setUint16(8, method, true);
		local.setUint32(18, stored.byteLength, true);
		local.setUint32(22, size, true);
		local.setUint16(26, name.byteLength, true);
		parts.push(new Uint8Array(local.buffer), name, stored);

		const extra = zip64 ? new DataView(new ArrayBuffer(28)) : null;
		if (extra) {
			extra.setUint16(0, 1, true);
			extra.setUint16(2, 24, true);
			extra.setBigUint64(4, BigInt(size), true);
			extra.setBigUint64(12, BigInt(stored.byteLength), true);
			extra.setBigUint64(20, BigInt(offset), true);
		}
		const header = new DataView(new ArrayBuffer(46));
		header.setUint32(0, 0x02014b50, true);
		header.setUint16(4, 45, true);
		header.setUint16(6, 20, true);
		header.setUint16(8, flags, true);
		header.setUint16(10, method, true);
		header.setUint32(
			20,
			extra ? 0xffffffff : (entry.declaredCompressedSize ?? stored.byteLength),
			true,
		);
		header.setUint32(24, extra ? 0xffffffff : size, true);
		header.setUint16(28, name.byteLength, true);
		header.setUint16(30, extra ? extra.byteLength : 0, true);
		header.setUint32(42, extra ? 0xffffffff : offset, true);
		central.push(new Uint8Array(header.buffer), name);
		if (extra) central.push(new Uint8Array(extra.buffer));
		offset += 30 + name.byteLength + stored.byteLength;
	}
	const directoryOffset = offset;
	const directorySize = central.reduce((sum, part) => sum + part.byteLength, 0);
	const tail: Uint8Array[] = [];
	if (zip64) {
		const record = new DataView(new ArrayBuffer(56));
		record.setUint32(0, 0x06064b50, true);
		record.setBigUint64(4, 44n, true);
		record.setBigUint64(24, BigInt(entries.length), true);
		record.setBigUint64(32, BigInt(entries.length), true);
		record.setBigUint64(40, BigInt(directorySize), true);
		record.setBigUint64(48, BigInt(directoryOffset), true);
		const locator = new DataView(new ArrayBuffer(20));
		locator.setUint32(0, 0x07064b50, true);
		locator.setBigUint64(8, BigInt(directoryOffset + directorySize), true);
		locator.setUint32(16, 1, true);
		tail.push(new Uint8Array(record.buffer), new Uint8Array(locator.buffer));
	}
	const end = new DataView(new ArrayBuffer(22));
	end.setUint32(0, 0x06054b50, true);
	end.setUint16(8, zip64 ? 0xffff : entries.length, true);
	end.setUint16(10, zip64 ? 0xffff : entries.length, true);
	end.setUint32(12, zip64 ? 0xffffffff : directorySize, true);
	end.setUint32(16, zip64 ? 0xffffffff : directoryOffset, true);
	tail.push(new Uint8Array(end.buffer));

	const all = [...parts, ...central, ...tail];
	const out = new Uint8Array(all.reduce((sum, part) => sum + part.byteLength, 0));
	let at = 0;
	for (const part of all) {
		out.set(part, at);
		at += part.byteLength;
	}
	return out.buffer;
}

/** A PNG header that sniffs as `width` x `height`; enough for the probe, not for a decoder. */
export function pngHeader(width: number, height: number): Uint8Array {
	const bytes = new Uint8Array(33);
	bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13], 0);
	bytes.set(encoder.encode("IHDR"), 12);
	const view = new DataView(bytes.buffer);
	view.setUint32(16, width);
	view.setUint32(20, height);
	return bytes;
}

export const comicInfoXml = (body: string): Uint8Array =>
	encoder.encode(`<?xml version="1.0"?><ComicInfo>${body}</ComicInfo>`);
