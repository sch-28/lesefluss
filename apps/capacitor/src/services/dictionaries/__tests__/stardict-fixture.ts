import { constants, crc32, deflateRawSync, gzipSync } from "node:zlib";

export type FixtureOptions = {
	name?: string;
	words: Array<[word: string, definition: string]>;
	synonyms?: Array<[synonym: string, headwordIndex: number]>;
	lang?: string;
	offsetBits?: 32 | 64;
	/** Store the definitions as dictzip with this chunk length. */
	dictzipChunk?: number;
	ifoExtra?: string;
	stem?: string;
	/** Null leaves it out, so each definition names its own types. Default `m`. */
	sameTypeSequence?: string | null;
	/** Definitions as raw bytes, for typed parts; replaces the encoded `words` definitions. */
	rawDefinitions?: Uint8Array[];
};

export type Fixture = { ifo: File; idx: File; dict: File; syn: File | null; dictBytes: Uint8Array };

const encoder = new TextEncoder();

function concat(parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
	const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
	let at = 0;
	for (const part of parts) {
		out.set(part, at);
		at += part.byteLength;
	}
	return out;
}

function u32(value: number): Uint8Array {
	const out = new Uint8Array(4);
	new DataView(out.buffer).setUint32(0, value);
	return out;
}

/** A dictzip file: every chunk but the last ends with a full flush and no final block. */
export function dictzip(data: Uint8Array, chunkLength: number): Uint8Array<ArrayBuffer> {
	const chunks: Uint8Array[] = [];
	for (let at = 0; at < data.byteLength; at += chunkLength) {
		const piece = data.subarray(at, at + chunkLength);
		chunks.push(new Uint8Array(deflateRawSync(piece, { finishFlush: constants.Z_FULL_FLUSH })));
	}
	const extraBody = new Uint8Array(6 + 2 * chunks.length);
	const body = new DataView(extraBody.buffer);
	body.setUint16(0, 1, true);
	body.setUint16(2, chunkLength, true);
	body.setUint16(4, chunks.length, true);
	for (const [i, chunk] of chunks.entries()) body.setUint16(6 + 2 * i, chunk.byteLength, true);
	const subfield = new Uint8Array(4);
	subfield.set([0x52, 0x41]);
	new DataView(subfield.buffer).setUint16(2, extraBody.byteLength, true);
	const header = new Uint8Array(12);
	header.set([0x1f, 0x8b, 8, 0x04, 0, 0, 0, 0, 0, 3]);
	new DataView(header.buffer).setUint16(10, subfield.byteLength + extraBody.byteLength, true);
	const trailer = new Uint8Array(8);
	const view = new DataView(trailer.buffer);
	view.setUint32(0, crc32(data), true);
	view.setUint32(4, data.byteLength, true);
	// As dictd's dictzip does: the final empty block follows the table's chunks.
	const finalBlock = new Uint8Array([0x03, 0x00]);
	return concat([header, subfield, extraBody, ...chunks, finalBlock, trailer]);
}

export function buildStardict(options: FixtureOptions): Fixture {
	const stem = options.stem ?? "test";
	const bits = options.offsetBits ?? 32;
	const defs =
		options.rawDefinitions ?? options.words.map(([, definition]) => encoder.encode(definition));
	const dictBytes = concat(defs);
	const idxParts: Uint8Array[] = [];
	let offset = 0;
	options.words.forEach(([word], i) => {
		const size = defs[i]?.byteLength ?? 0;
		idxParts.push(encoder.encode(word), new Uint8Array([0]));
		if (bits === 64) idxParts.push(u32(0));
		idxParts.push(u32(offset), u32(size));
		offset += size;
	});
	const idx = concat(idxParts);
	const syn = options.synonyms
		? concat(
				options.synonyms.flatMap(([word, at]) => [
					encoder.encode(word),
					new Uint8Array([0]),
					u32(at),
				]),
			)
		: null;
	const lines = [
		"StarDict's dict ifo file",
		`version=${bits === 64 ? "3.0.0" : "2.4.2"}`,
		`bookname=${options.name ?? "Test Dictionary"}`,
		`wordcount=${options.words.length}`,
		`idxfilesize=${idx.byteLength}`,
		...(bits === 64 ? ["idxoffsetbits=64"] : []),
		...(syn ? [`synwordcount=${options.synonyms?.length}`] : []),
		...(options.lang ? [`lang=${options.lang}`] : []),
		...(options.sameTypeSequence === null
			? []
			: [`sametypesequence=${options.sameTypeSequence ?? "m"}`]),
		...(options.ifoExtra ? [options.ifoExtra] : []),
		"",
	];
	const dict = options.dictzipChunk
		? new File([dictzip(dictBytes, options.dictzipChunk)], `${stem}.dict.dz`)
		: new File([dictBytes], `${stem}.dict`);
	return {
		ifo: new File([lines.join("\n")], `${stem}.ifo`),
		idx: new File([idx], `${stem}.idx`),
		dict,
		syn: syn ? new File([syn], `${stem}.syn`) : null,
		dictBytes,
	};
}

export const filesOf = (fixture: Fixture): File[] =>
	[fixture.ifo, fixture.idx, fixture.dict, fixture.syn].filter((f): f is File => f !== null);

export async function bytesOf(file: File): Promise<Uint8Array<ArrayBuffer>> {
	return new Uint8Array(await file.arrayBuffer());
}

function tarHeader(name: string, size: number, type = "0"): Uint8Array {
	const header = new Uint8Array(512);
	const put = (text: string, at: number) => header.set(encoder.encode(text), at);
	put(name.slice(0, 100), 0);
	put("0000644\0", 100);
	put("0000000\0", 108);
	put("0000000\0", 116);
	put(`${size.toString(8).padStart(11, "0")}\0`, 124);
	put("00000000000\0", 136);
	put("        ", 148);
	put(type, 156);
	put("ustar\0", 257);
	put("00", 263);
	let sum = 0;
	for (const b of header) sum += b;
	put(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
	return header;
}

/** Rewrites a tar header's size field and its checksum. */
export function setTarSize(header: Uint8Array, size: number): void {
	header.set(encoder.encode(`${size.toString(8).padStart(11, "0")}\0`), 124);
	header.fill(0x20, 148, 156);
	let sum = 0;
	for (let i = 0; i < 512; i++) sum += header[i] ?? 0;
	header.set(encoder.encode(`${sum.toString(8).padStart(6, "0")}\0 `), 148);
}

export function tar(entries: Array<{ name: string; bytes: Uint8Array }>): Uint8Array<ArrayBuffer> {
	const parts: Uint8Array[] = [];
	for (const { name, bytes } of entries) {
		if (name.length > 100) {
			const long = encoder.encode(`${name}\0`);
			parts.push(
				tarHeader("././@LongLink", long.byteLength, "L"),
				long,
				new Uint8Array((512 - (long.byteLength % 512)) % 512),
			);
		}
		parts.push(
			tarHeader(name, bytes.byteLength),
			bytes,
			new Uint8Array((512 - (bytes.byteLength % 512)) % 512),
		);
	}
	parts.push(new Uint8Array(1024));
	return concat(parts);
}

export const gzip = (bytes: Uint8Array) => new Uint8Array(gzipSync(bytes));
