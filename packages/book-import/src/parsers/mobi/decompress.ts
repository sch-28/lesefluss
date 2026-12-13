import { ImportLimitError } from "../../utils/import-limits";

function damaged(): never {
	throw new Error("IMPORT_DAMAGED");
}

/** Bytes written so far, refusing to grow past the import's text limit. */
export class TextSink {
	private buf: Uint8Array;
	length = 0;

	constructor(
		readonly limit: number,
		initial = 64 * 1024,
	) {
		this.buf = new Uint8Array(Math.min(initial, limit));
	}

	private room(n: number): void {
		const need = this.length + n;
		if (need > this.limit) throw new ImportLimitError("IMPORT_TOO_LARGE");
		if (need <= this.buf.length) return;
		const next = new Uint8Array(Math.min(this.limit, Math.max(need, this.buf.length * 2)));
		next.set(this.buf.subarray(0, this.length));
		this.buf = next;
	}

	push(byte: number): void {
		this.room(1);
		this.buf[this.length++] = byte;
	}

	append(bytes: Uint8Array): void {
		this.room(bytes.length);
		this.buf.set(bytes, this.length);
		this.length += bytes.length;
	}

	/** Copies `len` bytes from `dist` back, overlapping as LZ77 does. */
	copyBack(dist: number, len: number): void {
		if (dist <= 0 || dist > this.length) damaged();
		this.room(len);
		for (let k = 0; k < len; k++) {
			this.buf[this.length] = this.buf[this.length - dist];
			this.length++;
		}
	}

	bytes(): Uint8Array {
		return this.buf.subarray(0, this.length);
	}
}

/** PalmDOC's LZ77 variant, appended to `out`. */
export function decompressPalmDoc(src: Uint8Array, out: TextSink): void {
	let i = 0;
	while (i < src.length) {
		const c = src[i++];
		if (c === 0 || (c >= 0x09 && c <= 0x7f)) out.push(c);
		else if (c <= 0x08) {
			if (i + c > src.length) damaged();
			out.append(src.subarray(i, i + c));
			i += c;
		} else if (c <= 0xbf) {
			if (i >= src.length) damaged();
			const pair = ((c << 8) | src[i++]) & 0x3fff;
			out.copyBack(pair >> 3, (pair & 7) + 3);
		} else {
			out.push(0x20);
			out.push(c ^ 0x80);
		}
	}
}

/** Bytes a text record carries after its text, per the header's extra-data flags. */
export function trailingSize(record: Uint8Array, flags: number): number {
	let size = 0;
	for (let bits = flags >> 1; bits; bits >>= 1) {
		if (!(bits & 1)) continue;
		let value = 0;
		let shift = 0;
		for (let p = record.length - size - 1; p >= 0; p--) {
			const b = record[p];
			value |= (b & 0x7f) << shift;
			shift += 7;
			if (b & 0x80 || shift >= 28) break;
		}
		size += value;
		if (size > record.length) damaged();
	}
	if (flags & 1) {
		const at = record.length - size - 1;
		if (at < 0) damaged();
		size += (record[at] & 3) + 1;
	}
	return Math.min(size, record.length);
}

const TWO_32 = 2 ** 32;
/** Deeper than any real dictionary nests its phrases. */
const MAX_PHRASE_DEPTH = 32;
/** A phrase expands to a few words; this keeps a hostile dictionary's memo bounded. */
const MAX_PHRASE_BYTES = 256 * 1024;
/** All expanded phrases kept; a real dictionary's whole memo stays far below. */
const MAX_MEMO_BYTES = 32 * 1024 * 1024;

type Phrase = { data: Uint8Array; literal: boolean };

/** Mobipocket's Huffman coding: a HUFF table and the CDIC phrase dictionaries after it. */
export class HuffCdic {
	private readonly codeLen: number[] = [];
	private readonly terminal: boolean[] = [];
	private readonly maxCode1: number[] = [];
	private readonly minCode: number[] = [0];
	private readonly maxCode: number[] = [0];
	private readonly phrases: (Phrase | null)[] = [];
	private memoBytes = 0;

	constructor(records: Uint8Array[]) {
		const [huff, ...cdics] = records;
		if (!huff || huff.length < 24 || latin(huff, 0, 4) !== "HUFF") damaged();
		const view = viewOf(huff);
		const off1 = view.getUint32(8);
		const off2 = view.getUint32(12);
		if (off1 + 256 * 4 > huff.length || off2 + 64 * 4 > huff.length) damaged();
		for (let i = 0; i < 256; i++) {
			const v = view.getUint32(off1 + i * 4);
			const len = v & 0x1f;
			if (len === 0) damaged();
			this.codeLen.push(len);
			this.terminal.push((v & 0x80) !== 0);
			this.maxCode1.push(((v >>> 8) + 1) * 2 ** (32 - len) - 1);
		}
		for (let len = 1; len <= 32; len++) {
			const scale = 2 ** (32 - len);
			this.minCode.push(view.getUint32(off2 + (len - 1) * 8) * scale);
			this.maxCode.push((view.getUint32(off2 + (len - 1) * 8 + 4) + 1) * scale - 1);
		}
		for (const cdic of cdics) {
			if (cdic.length < 16 || latin(cdic, 0, 4) !== "CDIC") damaged();
			const cv = viewOf(cdic);
			const total = cv.getUint32(8);
			const bits = cv.getUint32(12);
			if (bits > 31) damaged();
			const n = Math.min(2 ** bits, total - this.phrases.length);
			for (let k = 0; k < n; k++) {
				if (16 + k * 2 + 2 > cdic.length) damaged();
				const off = 16 + cv.getUint16(16 + k * 2);
				if (off + 2 > cdic.length) damaged();
				const blen = cv.getUint16(off);
				const end = off + 2 + (blen & 0x7fff);
				if (end > cdic.length) damaged();
				this.phrases.push({ data: cdic.subarray(off + 2, end), literal: (blen & 0x8000) !== 0 });
			}
		}
	}

	unpack(data: Uint8Array, out: TextSink, depth = 0): void {
		if (depth > MAX_PHRASE_DEPTH) damaged();
		const bits = data.length * 8;
		let pos = 0;
		for (;;) {
			const code = read32(data, pos);
			let len = this.codeLen[code >>> 24];
			let max = this.maxCode1[code >>> 24];
			if (!this.terminal[code >>> 24]) {
				while (len <= 32 && code < this.minCode[len]) len++;
				if (len > 32) damaged();
				max = this.maxCode[len];
			}
			pos += len;
			if (pos > bits) return;
			const r = Math.floor((max - code) / 2 ** (32 - len));
			const phrase = this.phrases[r];
			if (!phrase) damaged();
			if (phrase.literal) {
				out.append(phrase.data);
				continue;
			}
			this.phrases[r] = null;
			const expanded = new TextSink(Math.min(MAX_PHRASE_BYTES, out.limit - out.length), 256);
			this.unpack(phrase.data, expanded, depth + 1);
			const bytes = expanded.bytes();
			this.memoBytes += bytes.length;
			if (this.memoBytes > MAX_MEMO_BYTES) throw new ImportLimitError("IMPORT_TOO_LARGE");
			this.phrases[r] = { data: bytes, literal: true };
			out.append(bytes);
		}
	}
}

/** The 32 bits starting at bit `pos`, zero past the end. */
function read32(data: Uint8Array, pos: number): number {
	const at = pos >>> 3;
	let v = 0;
	for (let k = 0; k < 5; k++) v = v * 256 + (data[at + k] ?? 0);
	return Math.floor(v / 2 ** (8 - (pos & 7))) % TWO_32;
}

export function viewOf(bytes: Uint8Array): DataView {
	return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

export function latin(bytes: Uint8Array, start: number, len: number): string {
	let s = "";
	for (let i = start; i < start + len && i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
	return s;
}
