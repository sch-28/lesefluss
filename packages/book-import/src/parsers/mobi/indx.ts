import { latin, viewOf } from "./decompress";

/** More than any real book's skeleton, fragment or NCX table holds. */
const MAX_ENTRIES = 200_000;
/** Real tables describe a handful of tags in one or two control bytes; each entry walks all of them. */
const MAX_TAGX = 64;
const MAX_CONTROL_BYTES = 8;
/** The tags the skeleton, fragment and NCX readers use; storing every tag of a hostile table costs gigabytes. */
const KEPT_TAGS = new Set([1, 3, 4, 6]);
/** Values kept across one table; a real NCX keeps a few per entry. */
const MAX_TAG_VALUES = 300_000;

export type IndexEntry = { name: string; tags: Map<number, number[]> };

function damaged(): never {
	throw new Error("IMPORT_DAMAGED");
}

/** The strings an index's entries name by offset: a varint length, then the bytes. */
export class Cncx {
	constructor(
		private readonly records: Uint8Array[],
		private readonly decoder: TextDecoder,
	) {}

	get(offset: number | undefined): string | null {
		if (offset === undefined) return null;
		const record = this.records[Math.floor(offset / 0x10000)];
		if (!record) return null;
		const { value, next } = varint(record, offset % 0x10000);
		if (next + value > record.length) return null;
		return this.decoder.decode(record.subarray(next, next + value));
	}
}

/** A forward varint: seven bits a byte, the high bit set on the last. */
function varint(bytes: Uint8Array, at: number): { value: number; next: number } {
	let value = 0;
	let p = at;
	while (p < bytes.length) {
		const b = bytes[p++];
		value = value * 128 + (b & 0x7f);
		if (b & 0x80 || p - at >= 5) break;
	}
	return { value, next: p };
}

type TagX = { tag: number; perEntry: number; mask: number; eof: boolean };

/** An INDX table whose header is `records[at]`, as calibre's `read_index` reads it. */
export function readIndex(
	records: Uint8Array[],
	at: number,
	codec: string,
): { entries: IndexEntry[]; cncx: Cncx } {
	const head = records[at];
	if (!head || head.length < 56 || latin(head, 0, 4) !== "INDX") damaged();
	const view = viewOf(head);
	const tagxAt = view.getUint32(4);
	const count = view.getUint32(24);
	const ncncx = view.getUint32(52);
	if (at + 1 + count + ncncx > records.length || tagxAt + 12 > head.length) damaged();
	if (latin(head, tagxAt, 4) !== "TAGX") damaged();
	const tagxEnd = Math.min(head.length, tagxAt + view.getUint32(tagxAt + 4));
	const controlBytes = view.getUint32(tagxAt + 8);
	if (controlBytes > MAX_CONTROL_BYTES || (tagxEnd - tagxAt - 12) / 4 > MAX_TAGX) damaged();
	const tagx: TagX[] = [];
	for (let p = tagxAt + 12; p + 4 <= tagxEnd; p += 4)
		tagx.push({ tag: head[p], perEntry: head[p + 1], mask: head[p + 2], eof: head[p + 3] === 1 });

	const decoder = new TextDecoder(codec);
	const cncx = new Cncx(records.slice(at + 1 + count, at + 1 + count + ncncx), decoder);
	const entries: IndexEntry[] = [];
	let kept = 0;
	for (let r = at + 1; r <= at + count; r++) {
		const data = records[r];
		if (data.length < 28 || latin(data, 0, 4) !== "INDX") damaged();
		const dv = viewOf(data);
		const idxt = dv.getUint32(20);
		const n = dv.getUint32(24);
		if (idxt + 4 + n * 2 > data.length || entries.length + n > MAX_ENTRIES) damaged();
		for (let j = 0; j < n; j++) {
			const start = dv.getUint16(idxt + 4 + j * 2);
			const end = j + 1 < n ? dv.getUint16(idxt + 4 + (j + 1) * 2) : idxt;
			if (start >= end || end > data.length) damaged();
			const entry = data.subarray(start, end);
			const nameLength = entry[0];
			if (1 + nameLength + controlBytes > entry.length) damaged();
			const tags = tagMap(controlBytes, tagx, entry.subarray(1 + nameLength));
			for (const values of tags.values()) kept += values.length;
			if (kept > MAX_TAG_VALUES) damaged();
			entries.push({ name: latin(entry, 1, nameLength), tags });
		}
	}
	return { entries, cncx };
}

function bitCount(n: number): number {
	let c = 0;
	for (let v = n; v; v >>= 1) c += v & 1;
	return c;
}

function tagMap(controlCount: number, tagx: TagX[], data: Uint8Array): Map<number, number[]> {
	let control = 0;
	let pos = controlCount;
	const pending: { tag: number; count: number | null; bytes: number | null; perEntry: number }[] =
		[];
	for (const x of tagx) {
		if (x.eof) {
			control++;
			continue;
		}
		if (control >= controlCount) break;
		let value = data[control] & x.mask;
		if (value === 0) continue;
		if (value === x.mask) {
			if (bitCount(x.mask) > 1) {
				const v = varint(data, pos);
				pos = v.next;
				pending.push({ tag: x.tag, count: null, bytes: v.value, perEntry: x.perEntry });
			} else pending.push({ tag: x.tag, count: 1, bytes: null, perEntry: x.perEntry });
		} else {
			for (let mask = x.mask; !(mask & 1); mask >>= 1) value >>= 1;
			pending.push({ tag: x.tag, count: value, bytes: null, perEntry: x.perEntry });
		}
	}
	const tags = new Map<number, number[]>();
	for (const p of pending) {
		const values: number[] = [];
		if (p.count !== null) {
			for (let k = 0; k < p.count * p.perEntry && pos < data.length; k++) {
				const v = varint(data, pos);
				pos = v.next;
				values.push(v.value);
			}
		} else {
			const end = pos + (p.bytes ?? 0);
			while (pos < end && pos < data.length) {
				const v = varint(data, pos);
				pos = v.next;
				values.push(v.value);
			}
		}
		if (values.length > 0 && KEPT_TAGS.has(p.tag)) tags.set(p.tag, values);
	}
	return tags;
}
