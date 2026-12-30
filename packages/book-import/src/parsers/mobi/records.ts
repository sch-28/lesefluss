import { MAX_TEXT_ENTRY_BYTES } from "../../utils/import-limits";
import { decompressPalmDoc, HuffCdic, latin, TextSink, trailingSize, viewOf } from "./decompress";

export const NULL_INDEX = 0xffffffff;

function damaged(): never {
	throw new Error("IMPORT_DAMAGED");
}

/** A KFX book: a `CONT` container, or the DRMION wrapper a Kindle stores it in. */
export function isKfxContainer(bytes: Uint8Array): boolean {
	return latin(bytes, 0, 4) === "CONT" || latin(bytes, 0, 7) === "\xeaDRMION";
}

/** The records of a Palm database, each a view into the file. */
export function readPalmDb(bytes: Uint8Array): { kind: "mobi" | "palmdoc"; records: Uint8Array[] } {
	if (isKfxContainer(bytes)) throw new Error("IMPORT_KFX");
	if (bytes.length < 78) damaged();
	const ident = latin(bytes, 60, 8);
	const kind = ident === "BOOKMOBI" ? "mobi" : ident === "TEXtREAd" ? "palmdoc" : damaged();
	const view = viewOf(bytes);
	const count = view.getUint16(76);
	if (count === 0 || 78 + count * 8 > bytes.length) damaged();
	const offsets: number[] = [];
	for (let i = 0; i < count; i++) offsets.push(view.getUint32(78 + i * 8));
	const records = offsets.map((start, i) => {
		const end = i + 1 < count ? offsets[i + 1] : bytes.length;
		if (start > end || end > bytes.length) damaged();
		return bytes.subarray(start, end);
	});
	return { kind, records };
}

export type BookHeader = {
	compression: number;
	textLength: number;
	textRecords: number;
	encrypted: boolean;
	codec: "utf-8" | "windows-1252";
	version: number;
	fullName: string | null;
	firstResource: number;
	huffRecord: number;
	huffCount: number;
	extraFlags: number;
	fdst: number;
	ncx: number;
	frag: number;
	skel: number;
	exth: Map<number, Uint8Array[]>;
};

/** Record 0 of a MOBI or KF8 part (or of a plain PalmDOC, which has no MOBI header). */
export function readBookHeader(rec0: Uint8Array): BookHeader {
	if (rec0.length < 16) damaged();
	const view = viewOf(rec0);
	const hasMobi = rec0.length >= 24 && latin(rec0, 16, 4) === "MOBI";
	const headerLength = hasMobi ? view.getUint32(20) : 0;
	const headerEnd = Math.min(rec0.length, 16 + headerLength);
	const u32 = (off: number) => (off + 4 <= headerEnd ? view.getUint32(off) : NULL_INDEX);
	const version = hasMobi ? u32(36) : 0;
	const codec = u32(28) === 65001 ? "utf-8" : "windows-1252";
	const exth = new Map<number, Uint8Array[]>();
	if (hasMobi && (u32(128) & 0x40) !== 0 && u32(128) !== NULL_INDEX)
		readExth(rec0, headerEnd, exth);
	let fullName: string | null = null;
	const nameAt = u32(84);
	const nameLength = u32(88);
	if (hasMobi && nameAt !== NULL_INDEX && nameLength < 4096 && nameAt + nameLength <= rec0.length)
		fullName = new TextDecoder(codec).decode(rec0.subarray(nameAt, nameAt + nameLength)) || null;
	return {
		compression: view.getUint16(0),
		textLength: view.getUint32(4),
		textRecords: view.getUint16(8),
		encrypted: hasMobi && view.getUint16(12) !== 0,
		codec,
		version,
		fullName,
		firstResource: u32(108),
		huffRecord: u32(112),
		huffCount: u32(116),
		extraFlags: version >= 5 && headerLength >= 0xe4 ? view.getUint16(242) : 0,
		fdst: version >= 8 ? u32(192) : NULL_INDEX,
		ncx: u32(244),
		frag: version >= 8 ? u32(248) : NULL_INDEX,
		skel: version >= 8 ? u32(252) : NULL_INDEX,
		exth,
	};
}

function readExth(rec0: Uint8Array, at: number, into: Map<number, Uint8Array[]>): void {
	if (at + 12 > rec0.length || latin(rec0, at, 4) !== "EXTH") return;
	const view = viewOf(rec0);
	const count = view.getUint32(at + 8);
	let p = at + 12;
	for (let i = 0; i < count && p + 8 <= rec0.length; i++) {
		const type = view.getUint32(p);
		const len = view.getUint32(p + 4);
		if (len < 8 || p + len > rec0.length) return;
		const list = into.get(type) ?? [];
		list.push(rec0.subarray(p + 8, p + len));
		into.set(type, list);
		p += len;
	}
}

export function exthNumber(header: BookHeader, type: number): number | null {
	const value = header.exth.get(type)?.[0];
	return value && value.length === 4 ? viewOf(value).getUint32(0) : null;
}

export function exthStrings(header: BookHeader, type: number): string[] {
	const decoder = new TextDecoder(header.codec);
	return (header.exth.get(type) ?? [])
		.map((v) => decoder.decode(v).replace(/\s+/g, " ").trim())
		.filter(Boolean);
}

/**
 * The decompressed text of a part whose record 0 is `records[base]`, bounded
 * by the import's text limit whatever the records claim to expand to.
 */
export function readText(records: Uint8Array[], base: number, header: BookHeader): Uint8Array {
	if (header.encrypted) throw new Error("IMPORT_DRM");
	const out = new TextSink(MAX_TEXT_ENTRY_BYTES);
	let huff: HuffCdic | null = null;
	if (header.compression === 17480) {
		const from = base + header.huffRecord;
		if (
			header.huffRecord === NULL_INDEX ||
			header.huffCount < 2 ||
			from + header.huffCount > records.length
		)
			damaged();
		huff = new HuffCdic(records.slice(from, from + header.huffCount));
	} else if (header.compression !== 1 && header.compression !== 2) damaged();
	if (base + header.textRecords >= records.length) damaged();
	for (let i = 1; i <= header.textRecords; i++) {
		const record = records[base + i];
		const data = record.subarray(0, record.length - trailingSize(record, header.extraFlags));
		if (huff) huff.unpack(data, out);
		else if (header.compression === 2) decompressPalmDoc(data, out);
		else out.append(data);
	}
	return out.bytes();
}
