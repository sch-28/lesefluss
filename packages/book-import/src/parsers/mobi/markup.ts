import { ImportLimitError, MAX_TEXT_ENTRY_BYTES } from "../../utils/import-limits";
import { readIndex } from "./indx";
import { type BookHeader, NULL_INDEX } from "./records";

/**
 * The book's HTML is rebuilt on a binary string (one char per byte), since
 * every offset MOBI stores counts bytes of the text, and decoded only once it
 * is whole.
 */
export function binaryString(bytes: Uint8Array): string {
	let s = "";
	for (let i = 0; i < bytes.length; i += 0x8000)
		s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	return s;
}

export function bytesOf(binary: string): Uint8Array {
	const out = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
	return out;
}

export type TocEntry = { title: string; level: number; id: string };

export type BookHtml = { html: string; toc: TocEntry[] };

export const resourceKey = (record: number) => `lf-res-${record}`;
export const BREAK_ID = "lf-break-";
/** Piece steps for splicing fragments into skeletons; real books stay far below. */
const MAX_SPLICE_WORK = 1 << 26;

/**
 * Inserts `<a id>` markers at byte positions, moving one that falls inside a
 * tag to after it. One forward pass, so hostile anchor counts stay linear.
 */
function insertAnchors(text: string, anchors: Map<number, Set<string>>): string {
	const positions = [...anchors.keys()].sort((a, b) => a - b);
	const out: string[] = [];
	let from = 0;
	let scanned = 0;
	let inTag = false;
	for (const raw of positions) {
		let at = Math.max(from, Math.min(raw, text.length));
		for (; scanned < at; scanned++) {
			const c = text.charCodeAt(scanned);
			if (c === 0x3c) inTag = true;
			else if (c === 0x3e) inTag = false;
		}
		if (inTag) {
			const close = text.indexOf(">", at);
			at = close < 0 ? text.length : close + 1;
			scanned = at;
			inTag = false;
		}
		out.push(text.slice(from, at));
		for (const id of anchors.get(raw) ?? []) out.push(`<a id="${id}"></a>`);
		from = at;
	}
	out.push(text.slice(from));
	return out.join("");
}

/**
 * The tag regexes below all end on `>`; past the last one none can match, and
 * leaving that tail out keeps a hostile run of unclosed openers from making
 * each failed match scan to the end of the text.
 */
function onTags(html: string, rewrite: (tags: string) => string): string {
	const end = html.lastIndexOf(">") + 1;
	return rewrite(html.slice(0, end)) + html.slice(end);
}

/** The ranges of each `<name ...>…</name>`, found with indexOf so a missing close tag costs one scan. */
function elements(
	html: string,
	name: string,
): { start: number; open: number; close: number; end: number }[] {
	const lower = html.toLowerCase();
	const found: { start: number; open: number; close: number; end: number }[] = [];
	const closeTag = `</${name}>`;
	let from = 0;
	for (;;) {
		const start = lower.indexOf(`<${name}`, from);
		if (start < 0) return found;
		const after = lower.charCodeAt(start + name.length + 1);
		if (!(after === 0x3e || after === 0x2f || after <= 0x20)) {
			from = start + 1;
			continue;
		}
		const tagEnd = lower.indexOf(">", start);
		if (tagEnd < 0) return found;
		const close = lower.indexOf(closeTag, tagEnd);
		if (close < 0) return found;
		found.push({ start, open: tagEnd + 1, close, end: close + closeTag.length });
		from = close + closeTag.length;
	}
}

function withoutElements(html: string, name: string): string {
	const out: string[] = [];
	let from = 0;
	for (const { start, end } of elements(html, name)) {
		out.push(html.slice(from, start));
		from = end;
	}
	out.push(html.slice(from));
	return out.join("");
}

function addAnchor(anchors: Map<number, Set<string>>, at: number, id: string): void {
	const ids = anchors.get(at);
	if (ids) ids.add(id);
	else anchors.set(at, new Set([id]));
}

type Ncx = { title: string; level: number; pos: number | null; fid: [number, number] | null }[];

function readNcx(records: Uint8Array[], base: number, header: BookHeader): Ncx {
	if (header.ncx === NULL_INDEX || base + header.ncx >= records.length) return [];
	try {
		const { entries, cncx } = readIndex(records, base + header.ncx, header.codec);
		return entries.flatMap(({ tags }) => {
			const title = cncx.get(tags.get(3)?.[0])?.replace(/\s+/g, " ").trim();
			if (!title) return [];
			const fid = tags.get(6);
			return [
				{
					title,
					level: (tags.get(4)?.[0] ?? 0) + 1,
					pos: tags.get(1)?.[0] ?? null,
					fid: fid && fid.length >= 2 ? ([fid[0], fid[1]] as [number, number]) : null,
				},
			];
		});
	} catch {
		// A table of contents is optional: the headings or page breaks stand in for a broken one.
		return [];
	}
}

const PAGE_BREAK = /<mbp:pagebreak\b[^>]*>/gi;

/** An old (MOBI 6) book: one HTML stream with `filepos` links, `recindex` images and page breaks. */
export function mobi6Html(
	text: Uint8Array,
	records: Uint8Array[],
	header: BookHeader,
	isPlainText: boolean,
): BookHtml {
	let raw = binaryString(text);
	if (isPlainText) {
		raw = raw
			.split(/\r?\n/)
			.filter((line) => line.trim())
			.map((line) => `<p>${line.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</p>`)
			.join("");
		return { html: `<html><body>${raw}</body></html>`, toc: [] };
	}
	const anchors = new Map<number, Set<string>>();
	for (const m of raw.matchAll(/\bfilepos\s*=\s*["']?0*(\d+)/gi)) {
		const at = Number(m[1]);
		addAnchor(anchors, at, `filepos${at}`);
	}
	const toc: TocEntry[] = [];
	for (const entry of readNcx(records, 0, header)) {
		if (entry.pos === null) continue;
		addAnchor(anchors, entry.pos, `filepos${entry.pos}`);
		toc.push({ title: entry.title, level: entry.level, id: `filepos${entry.pos}` });
	}
	let breaks = 0;
	const html = onTags(withoutElements(insertAnchors(raw, anchors), "guide"), (tags) =>
		tags
			.replace(PAGE_BREAK, () => `<a id="${BREAK_ID}${++breaks}"></a>`)
			.replace(/<\/?mbp:[^>]*>/gi, "")
			.replace(/<a\b[^>]*>/gi, (tag) =>
				tag.replace(/\sfilepos\s*=\s*["']?0*(\d+)["']?/i, ' href="#filepos$1"'),
			)
			.replace(/<img\b[^>]*>/gi, (tag) => {
				const index = /\srecindex\s*=\s*["']?(\d+)/i.exec(tag)?.[1];
				if (!index || header.firstResource === NULL_INDEX) return tag;
				const key = resourceKey(header.firstResource + Number(index) - 1);
				return tag
					.replace(/\s(?:hi|lo)?recindex\s*=\s*["']?\d+["']?/gi, "")
					.replace(/^<img/i, `<img src="${key}"`);
			}),
	);
	return { html: `<a id="${BREAK_ID}0"></a>${html}`, toc };
}

type Frag = { insert: number; file: number; length: number };

/**
 * A KF8 book: the text flow cut into skeletons and fragments (calibre's
 * `build_parts`), rejoined into one body with the CSS flows inlined.
 * `kindle:pos` links point at fragment offsets, `kindle:embed` at resources
 * counted from `resourceBase`: the first header's first resource, since a
 * combined file keeps its images in the old part only (calibre's
 * `resource_offsets`).
 */
export function kf8Html(
	text: Uint8Array,
	records: Uint8Array[],
	base: number,
	header: BookHeader,
	resourceBase: number,
): BookHtml {
	const raw = binaryString(text);
	const flows = readFlows(records, base, header, raw);
	const flow0 = flows[0] ?? "";
	const skels: { start: number; length: number; frags: number }[] = [];
	if (header.skel !== NULL_INDEX)
		for (const { tags } of readIndex(records, base + header.skel, header.codec).entries) {
			const at = tags.get(6) ?? [];
			skels.push({ start: at[0] ?? 0, length: at[1] ?? 0, frags: tags.get(1)?.[0] ?? 0 });
		}
	const frags: Frag[] = [];
	if (header.frag !== NULL_INDEX)
		for (const { name, tags } of readIndex(records, base + header.frag, header.codec).entries) {
			frags.push({
				insert: Number.parseInt(name, 10) || 0,
				file: tags.get(3)?.[0] ?? 0,
				length: tags.get(6)?.[1] ?? 0,
			});
		}

	const parts: string[] = [];
	const fragAt: { part: number; at: number }[] = [];
	if (skels.length === 0) parts.push(flow0);
	let next = 0;
	let work = 0;
	// The SKEL index is unchecked: skeletons may overlap and re-read the whole flow.
	let total = 0;
	for (const skel of skels) {
		// Pieces, not one string re-sliced per fragment: that copies the whole skeleton each time.
		const pieces = [flow0.slice(skel.start, skel.start + skel.length)];
		let length = pieces[0].length;
		let ptr = skel.start + skel.length;
		for (let i = 0; i < skel.frags && next < frags.length; i++, next++) {
			const frag = frags[next];
			const at = Math.max(0, Math.min(length, frag.insert - skel.start));
			let index = 0;
			let offset = at;
			while (index < pieces.length - 1 && offset >= pieces[index].length) {
				offset -= pieces[index].length;
				index++;
			}
			work += index + pieces.length;
			if (work > MAX_SPLICE_WORK) throw new ImportLimitError("IMPORT_TOO_LARGE");
			const piece = pieces[index];
			const text = flow0.slice(ptr, ptr + frag.length);
			pieces.splice(index, 1, piece.slice(0, offset), text, piece.slice(offset));
			length += text.length;
			if (total + length > MAX_TEXT_ENTRY_BYTES) throw new ImportLimitError("IMPORT_TOO_LARGE");
			ptr += frag.length;
			fragAt[next] = { part: parts.length, at };
		}
		total += length;
		if (total > MAX_TEXT_ENTRY_BYTES) throw new ImportLimitError("IMPORT_TOO_LARGE");
		parts.push(pieces.join(""));
	}

	const anchorsOf = parts.map(() => new Map<number, Set<string>>());
	const posId = (fid: number, off: number) => {
		const place = fragAt[fid];
		if (!place) return null;
		const id = `kpos-${fid}-${off}`;
		addAnchor(anchorsOf[place.part], place.at + off, id);
		return id;
	};
	const KINDLE_POS = /kindle:pos:fid:([0-9a-v]+):off:([0-9a-v]+)/gi;
	for (const part of parts)
		for (const m of part.matchAll(KINDLE_POS))
			posId(Number.parseInt(m[1], 32), Number.parseInt(m[2], 32));
	const toc: TocEntry[] = [];
	for (const entry of readNcx(records, base, header)) {
		const id = entry.fid ? posId(entry.fid[0], entry.fid[1]) : null;
		if (id) toc.push({ title: entry.title, level: entry.level, id });
	}

	const styles = new Set<string>();
	const inlinedFlows = new Set<number>();
	// Every FDST flow may span the whole text, so the CSS counts against the text limit.
	let cssBytes = 0;
	const bodies = parts.map((part, i) => {
		const html = insertAnchors(part, anchorsOf[i]);
		const [headAt] = elements(html, "head");
		const head = headAt ? html.slice(headAt.open, headAt.close) : "";
		for (const at of elements(head, "style")) styles.add(head.slice(at.start, at.end));
		const links = onTags(head, (tags) => tags.match(/<link\b[^<>]*>/gi)?.join("") ?? "");
		for (const m of links.matchAll(/<link\b[^<>]*kindle:flow:([0-9a-v]+)[^<>]*>/gi)) {
			const flow = Number.parseInt(m[1], 32);
			const css = flows[flow];
			if (!css || inlinedFlows.has(flow) || !/stylesheet/i.test(m[0])) continue;
			inlinedFlows.add(flow);
			cssBytes += css.length;
			if (total + cssBytes > MAX_TEXT_ENTRY_BYTES) throw new ImportLimitError("IMPORT_TOO_LARGE");
			styles.add(`<style>${css}</style>`);
		}
		const [bodyAt] = elements(html, "body");
		const content = bodyAt
			? html.slice(bodyAt.open, bodyAt.close)
			: headAt
				? html.slice(0, headAt.start) + html.slice(headAt.end)
				: html;
		return `<a id="${BREAK_ID}${i}"></a>${content}`;
	});
	const html = bodies
		.join("")
		.replace(
			KINDLE_POS,
			(_m, fid: string, off: string) =>
				`#kpos-${Number.parseInt(fid, 32)}-${Number.parseInt(off, 32)}`,
		)
		.replace(/kindle:embed:([0-9a-v]+)(\?[^"'\s)]*)?/gi, (_m, n: string) =>
			resourceKey(resourceBase + Number.parseInt(n, 32) - 1),
		);
	return { html: `<html><head>${[...styles].join("")}</head><body>${html}</body></html>`, toc };
}

function readFlows(records: Uint8Array[], base: number, header: BookHeader, raw: string): string[] {
	const fdst = header.fdst === NULL_INDEX ? undefined : records[base + header.fdst];
	if (!fdst || fdst.length < 12 || String.fromCharCode(...fdst.subarray(0, 4)) !== "FDST")
		return [raw];
	const view = new DataView(fdst.buffer, fdst.byteOffset, fdst.byteLength);
	const count = view.getUint32(8);
	const flows: string[] = [];
	for (let i = 0; i < count && 12 + i * 8 + 8 <= fdst.length; i++)
		flows.push(raw.slice(view.getUint32(12 + i * 8), view.getUint32(16 + i * 8)));
	return flows;
}
