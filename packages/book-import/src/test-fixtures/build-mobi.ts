/**
 * Builds small MOBI, KF8 and combined files the way kindlegen lays them out,
 * for the importer's tests. Only what the importer reads is written.
 */

const NULL = 0xffffffff;
const enc = new TextEncoder();

export type Compression = "none" | "palmdoc" | "huff";

function u16(n: number): number[] {
	return [(n >>> 8) & 0xff, n & 0xff];
}
function u32(n: number): number[] {
	return [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
}
function concat(parts: (Uint8Array | number[])[]): Uint8Array {
	const total = parts.reduce((n, p) => n + p.length, 0);
	const out = new Uint8Array(total);
	let at = 0;
	for (const p of parts) {
		out.set(p, at);
		at += p.length;
	}
	return out;
}
function setU32(b: Uint8Array, at: number, n: number): void {
	b.set(u32(n), at);
}
function setU16(b: Uint8Array, at: number, n: number): void {
	b.set(u16(n), at);
}

export function palmDb(records: Uint8Array[], ident = "BOOKMOBI"): ArrayBuffer {
	const head = new Uint8Array(78 + records.length * 8 + 2);
	head.set(enc.encode("fixture"), 0);
	head.set(enc.encode(ident), 60);
	setU16(head, 76, records.length);
	let offset = head.length;
	records.forEach((r, i) => {
		setU32(head, 78 + i * 8, offset);
		setU32(head, 82 + i * 8, i * 2);
		offset += r.length;
	});
	return concat([head, ...records]).buffer as ArrayBuffer;
}

/** PalmDOC LZ77: back-references for repeats, escapes for bytes it cannot store literally. */
export function palmDocCompress(src: Uint8Array): Uint8Array {
	const out: number[] = [];
	let i = 0;
	while (i < src.length) {
		let bestLen = 0;
		let bestDist = 0;
		for (let d = 1; d <= Math.min(i, 2047); d++) {
			let len = 0;
			while (len < 10 && i + len < src.length && src[i + len - d] === src[i + len]) len++;
			if (len > bestLen) {
				bestLen = len;
				bestDist = d;
			}
		}
		if (bestLen >= 3) {
			const pair = 0x8000 | (bestDist << 3) | (bestLen - 3);
			out.push(pair >> 8, pair & 0xff);
			i += bestLen;
			continue;
		}
		const c = src[i];
		if (c === 0x20 && i + 1 < src.length && src[i + 1] >= 0x40 && src[i + 1] <= 0x7f) {
			out.push(src[i + 1] ^ 0x80);
			i += 2;
		} else if (c === 0 || (c >= 0x09 && c <= 0x7f)) {
			out.push(c);
			i++;
		} else {
			out.push(1, c);
			i++;
		}
	}
	return Uint8Array.from(out);
}

/**
 * A HUFF table where every byte is its own 8-bit code for the CDIC phrase of
 * that number. Phrases are the literal byte, except those given in
 * `phrases`, which are coded strings again.
 */
export function huffRecords(phrases: Map<number, Uint8Array> = new Map()): Uint8Array[] {
	const huff = new Uint8Array(24 + 256 * 4 + 64 * 4);
	huff.set(enc.encode("HUFF"), 0);
	setU32(huff, 4, 0x18);
	setU32(huff, 8, 24);
	setU32(huff, 12, 24 + 256 * 4);
	for (let b = 0; b < 256; b++) setU32(huff, 24 + b * 4, ((2 * b) << 8) | 0x80 | 8);
	const entries: Uint8Array[] = [];
	for (let b = 0; b < 256; b++) {
		const coded = phrases.get(b);
		entries.push(coded ? concat([u16(coded.length), coded]) : concat([u16(0x8000 | 1), [b]]));
	}
	const table: number[] = [];
	let off = 256 * 2;
	for (const e of entries) {
		table.push(...u16(off));
		off += e.length;
	}
	const cdic = concat([enc.encode("CDIC"), u32(0x10), u32(256), u32(8), table, ...entries]);
	return [huff, cdic];
}

/** A trailing multibyte byte and one extra entry, as `extraFlags` 0b11 describes. */
const TRAILER = [0x00, 0x41, 0x42, 0x83];

export function textRecords(text: Uint8Array, compression: Compression, size = 64): Uint8Array[] {
	const out: Uint8Array[] = [];
	for (let at = 0; at < text.length; at += size) {
		const chunk = text.subarray(at, at + size);
		const body = compression === "palmdoc" ? palmDocCompress(chunk) : chunk;
		out.push(concat([body, TRAILER]));
	}
	return out;
}

export type HeaderFields = {
	compression: Compression;
	textLength: number;
	textRecords: number;
	version: number;
	encryption?: number;
	fullName?: string;
	firstResource?: number;
	huffRecord?: number;
	fdst?: number;
	ncx?: number;
	frag?: number;
	skel?: number;
	exth?: [number, Uint8Array][];
};

const HEADER_LENGTH = 0x108;

export function record0(f: HeaderFields): Uint8Array {
	const exthBody = concat(
		(f.exth ?? []).map(([type, data]) => concat([u32(type), u32(data.length + 8), data])),
	);
	const exth = concat([
		enc.encode("EXTH"),
		u32(12 + exthBody.length),
		u32(f.exth?.length ?? 0),
		exthBody,
	]);
	const name = enc.encode(f.fullName ?? "Full Name");
	const rec = new Uint8Array(16 + HEADER_LENGTH + exth.length + name.length + 4);
	setU16(rec, 0, f.compression === "none" ? 1 : f.compression === "palmdoc" ? 2 : 17480);
	setU32(rec, 4, f.textLength);
	setU16(rec, 8, f.textRecords);
	setU16(rec, 10, 4096);
	setU16(rec, 12, f.encryption ?? 0);
	rec.set(enc.encode("MOBI"), 16);
	for (let at = 20; at < 16 + HEADER_LENGTH; at += 4) setU32(rec, at, NULL);
	setU32(rec, 20, HEADER_LENGTH);
	setU32(rec, 24, 2);
	setU32(rec, 28, 65001);
	setU32(rec, 36, f.version);
	setU32(rec, 84, 16 + HEADER_LENGTH + exth.length);
	setU32(rec, 88, name.length);
	setU32(rec, 108, f.firstResource ?? NULL);
	setU32(rec, 112, f.huffRecord ?? NULL);
	setU32(rec, 116, f.compression === "huff" ? 2 : 0);
	setU32(rec, 128, 0x40);
	setU32(rec, 192, f.fdst ?? NULL);
	setU32(rec, 196, f.fdst === undefined ? 0 : 1);
	setU32(rec, 240, 0);
	setU16(rec, 242, 0b11);
	setU32(rec, 244, f.ncx ?? NULL);
	setU32(rec, 248, f.frag ?? NULL);
	setU32(rec, 252, f.skel ?? NULL);
	rec.set(exth, 16 + HEADER_LENGTH);
	rec.set(name, 16 + HEADER_LENGTH + exth.length);
	return rec;
}

function varint(n: number): number[] {
	const out = [n & 0x7f];
	for (let v = Math.floor(n / 128); v > 0; v = Math.floor(v / 128)) out.unshift(v & 0x7f);
	out[out.length - 1] |= 0x80;
	return out;
}

/** An INDX table: its header, one data record and the CNCX strings, in that order. */
export function indexRecords(
	tagx: [tag: number, perEntry: number][],
	entries: { name: string; tags: Map<number, number[]> }[],
	strings: string[] = [],
): { records: Uint8Array[]; cncxOffsets: number[] } {
	const cncxOffsets: number[] = [];
	const cncx: number[] = [];
	for (const s of strings) {
		cncxOffsets.push(cncx.length);
		const bytes = enc.encode(s);
		cncx.push(...varint(bytes.length), ...bytes);
	}
	const tagxBytes = concat([
		enc.encode("TAGX"),
		u32(12 + (tagx.length + 1) * 4),
		u32(1),
		...tagx.map(([tag, per], i) => [tag, per, 1 << i, 0]),
		[0, 0, 0, 1],
	]);
	const header = new Uint8Array(192 + tagxBytes.length);
	header.set(enc.encode("INDX"), 0);
	setU32(header, 4, 192);
	setU32(header, 24, 1);
	setU32(header, 52, strings.length > 0 ? 1 : 0);
	header.set(tagxBytes, 192);

	const encoded = entries.map(({ name, tags }) => {
		let control = 0;
		const values: number[] = [];
		tagx.forEach(([tag], i) => {
			const v = tags.get(tag);
			if (!v) return;
			control |= 1 << i;
			for (const n of v) values.push(...varint(n));
		});
		return concat([[name.length], enc.encode(name), [control], values]);
	});
	const offsets: number[] = [];
	let at = 192;
	for (const e of encoded) {
		offsets.push(at);
		at += e.length;
	}
	const idxt = concat([enc.encode("IDXT"), ...offsets.map(u16)]);
	const data = new Uint8Array(at + idxt.length);
	data.set(enc.encode("INDX"), 0);
	setU32(data, 20, at);
	setU32(data, 24, entries.length);
	let p = 192;
	for (const e of encoded) {
		data.set(e, p);
		p += e.length;
	}
	data.set(idxt, at);
	const records = [header, data];
	if (strings.length > 0) records.push(Uint8Array.from(cncx));
	return { records, cncxOffsets };
}

export function fdstRecord(flows: [number, number][]): Uint8Array {
	return concat([
		enc.encode("FDST"),
		u32(12),
		u32(flows.length),
		...flows.flatMap(([a, b]) => [u32(a), u32(b)]),
	]);
}

export const exthString = (s: string) => enc.encode(s);
export const exthU32 = (n: number) => Uint8Array.from(u32(n));
