import { bytesSource } from "../comic/archive";
import { blankDocument, convertDocument, documentPayload } from "../convert/document";
import { blobToDataUrl, type ImageSource, ImageStore } from "../convert/image-store";
import type { PdfByteSource } from "../pdf/range";
import type { BookPayload, DomParserLike, Parser, PrepareImage } from "../types";
import { normalizeCover } from "../utils/cover-image";
import { decodeXml } from "../utils/encoding";
import { titleFromFileName } from "../utils/file-format";
import {
	BLOB_IMAGE_LIMITS,
	MAX_IMAGE_BYTES,
	prepareImage,
	sniffImageType,
} from "../utils/image-analysis";
import { assertDocumentWithinLimit, ImportDeadline } from "../utils/import-limits";
import { assertBytes } from "../utils/raw-input";
import { declaresDoctypeOrEntity, nestsTooDeepOrUnclosed } from "../utils/untrusted-xml";
import { readZipDirectory, readZipEntry, withZipErrors, type ZipEntry } from "../utils/zip";
import { canParseDocx } from "./matchers";

/** Deeper than any real document's tables in tables; a hostile file nests thousands. */
const MAX_DEPTH = 256;
/**
 * Word's XML deflates far past the picture-sized zip ratio (an empty
 * 3000-row table measured 170x), so its parts are bounded by their inflated
 * size alone, all of them together within the text limit.
 */
const XML_PART_RATIO = Number.POSITIVE_INFINITY;
const ZIP_ERRORS = {
	damaged: "IMPORT_DAMAGED",
	encrypted: "IMPORT_PASSWORD",
	unsupported: "IMPORT_DAMAGED",
};
const OLE_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const OFF = new Set(["0", "false", "off", "none"]);
const MAX_LIST_LEVEL = 8;
const BREAK_TITLE_CHARS = 60;
/** Word for Windows writes its thumbnail as EMF/WMF, which no WebView decodes. */
const RASTER_IMAGE = /\.(png|jpe?g|gif|webp)$/i;

/**
 * The book-format DOCX importer. Word keeps a password-protected document in
 * an OLE container instead of a zip: that is refused with `IMPORT_PASSWORD`,
 * any other file that is no readable Word package with `IMPORT_DAMAGED`. Each
 * XML part is untrusted: a DOCTYPE or entity declaration is refused unparsed
 * (`IMPORT_UNSAFE_XML`), as is nesting past `MAX_DEPTH` (`IMPORT_TOO_DEEP`).
 * Only the document, its styles, numbering, notes and pictures are read:
 * comments, headers, text boxes and macros never are.
 */
export const docxFormatParser: Parser = {
	id: "docx-format",
	canParse: canParseDocx,
	async parse(input, _onProgress, options): Promise<BookPayload> {
		assertBytes(input);
		const domParser = options?.domParser?.() ?? new DOMParser();
		const deadline = new ImportDeadline(options?.bookFormat?.now);
		const pkg = await openPackage(input.bytes, domParser);
		return parseDocx(pkg, {
			fileName: input.fileName,
			original: { bytes: input.bytes, extension: "docx" },
			domParser,
			prepare: options?.prepareImage ?? prepareImage,
			deadline,
		});
	},
};

const startsWith = (bytes: Uint8Array, magic: readonly number[]) =>
	magic.every((b, i) => bytes[i] === b);

/** An OLE container holding Office's `EncryptedPackage` stream, named in UTF-16 in its directory. */
function holdsEncryptedPackage(bytes: Uint8Array): boolean {
	const needle = Array.from("EncryptedPackage").flatMap((c) => [c.charCodeAt(0), 0]);
	outer: for (let i = 0; i + needle.length <= bytes.length; i++) {
		for (let j = 0; j < needle.length; j++) if (bytes[i + j] !== needle[j]) continue outer;
		return true;
	}
	return false;
}

type Relationship = { type: string; target: string; external: boolean };

class DocxPackage {
	private readonly entries = new Map<string, ZipEntry>();
	private xmlBytes = 0;

	constructor(
		readonly source: PdfByteSource,
		entries: readonly ZipEntry[],
		private readonly domParser: DomParserLike,
	) {
		for (const entry of entries)
			if (!entry.name.endsWith("/")) this.entries.set(entry.name.toLowerCase(), entry);
	}

	/** Part names are case-insensitive in Office packages. */
	entry(path: string): ZipEntry | undefined {
		return this.entries.get(path.toLowerCase());
	}

	paths(): string[] {
		return [...this.entries.values()].map((e) => e.name);
	}

	/** The part's root element, or null when the package has no such part. */
	async xml(path: string): Promise<Element | null> {
		const entry = this.entry(path);
		if (!entry) return null;
		this.xmlBytes += entry.size;
		assertDocumentWithinLimit(this.xmlBytes);
		const bytes = await withZipErrors(ZIP_ERRORS, () =>
			readZipEntry(this.source, entry, XML_PART_RATIO),
		);
		return parseXml(bytes, this.domParser);
	}

	async bytes(path: string): Promise<Uint8Array | null> {
		const entry = this.entry(path);
		if (!entry) return null;
		return withZipErrors(ZIP_ERRORS, () => readZipEntry(this.source, entry));
	}

	/** The relationships of `part` ("" for the package itself), by id, targets resolved to part paths. */
	async rels(part: string): Promise<Map<string, Relationship>> {
		const dir = part.slice(0, part.lastIndexOf("/") + 1);
		const root = await this.xml(`${dir}_rels/${part.slice(dir.length)}.rels`);
		const out = new Map<string, Relationship>();
		for (const rel of kids(root, "Relationship")) {
			const id = rel.getAttribute("Id");
			const target = rel.getAttribute("Target");
			if (!id || !target || out.has(id)) continue;
			const external = rel.getAttribute("TargetMode") === "External";
			out.set(id, {
				type: rel.getAttribute("Type") ?? "",
				target: external ? target : resolvePart(dir, target),
				external,
			});
		}
		return out;
	}
}

async function openPackage(bytes: ArrayBuffer, domParser: DomParserLike): Promise<DocxPackage> {
	const head = new Uint8Array(bytes);
	if (startsWith(head, OLE_MAGIC))
		throw new Error(holdsEncryptedPackage(head) ? "IMPORT_PASSWORD" : "IMPORT_DAMAGED");
	if (!startsWith(head, [0x50, 0x4b, 0x03, 0x04])) throw new Error("IMPORT_DAMAGED");
	const source = bytesSource(bytes);
	const entries = await withZipErrors(ZIP_ERRORS, () => readZipDirectory(source));
	return new DocxPackage(source, entries, domParser);
}

/** `target` relative to the folder `dir`, as a part path without a leading slash. */
function resolvePart(dir: string, target: string): string {
	const parts = (target.startsWith("/") ? target.slice(1) : dir + target).split("/");
	const out: string[] = [];
	for (const part of parts) {
		if (part === "..") out.pop();
		else if (part !== "." && part !== "") out.push(part);
	}
	return out.join("/");
}

function parseXml(bytes: Uint8Array, domParser: DomParserLike): Element {
	const xml = decodeXml(bytes);
	if (declaresDoctypeOrEntity(xml)) throw new Error("IMPORT_UNSAFE_XML");
	if (nestsTooDeepOrUnclosed(xml, Number.POSITIVE_INFINITY)) throw new Error("IMPORT_DAMAGED");
	if (nestsTooDeepOrUnclosed(xml, MAX_DEPTH)) throw new Error("IMPORT_TOO_DEEP");
	let doc: Document;
	try {
		doc = domParser.parseFromString(xml, "application/xml");
	} catch {
		throw new Error("IMPORT_DAMAGED");
	}
	const root = doc.documentElement;
	if (!root || doc.getElementsByTagName("parsererror").length) throw new Error("IMPORT_DAMAGED");
	return root;
}

const kids = (el: Element | null | undefined, name: string): Element[] =>
	el ? Array.from(el.children).filter((c) => c.localName === name) : [];
const kid = (el: Element | null | undefined, name: string): Element | undefined =>
	kids(el, name)[0];
/** An attribute by its local name, whatever prefix the file binds its namespace to. */
function attr(el: Element | null | undefined, local: string): string | null {
	if (!el) return null;
	for (const a of Array.from(el.attributes))
		if (a.localName === local || a.name.endsWith(`:${local}`)) return a.value;
	return null;
}
/** A toggle property such as `<w:b/>`: on unless its value turns it off. */
const isOn = (el: Element | undefined) => !!el && !OFF.has((attr(el, "val") ?? "").toLowerCase());
const oneLine = (value: string | null | undefined) => (value ?? "").replace(/\s+/g, " ").trim();

function descendants(el: Element, name: string, skip: ReadonlySet<string> = new Set()): Element[] {
	const out: Element[] = [];
	const walk = (node: Element) => {
		for (const child of Array.from(node.children)) {
			if (skip.has(child.localName)) continue;
			if (child.localName === name) out.push(child);
			else walk(child);
		}
	};
	walk(el);
	return out;
}

type Style = {
	basedOn: string | null;
	heading: number | null;
	isTitle: boolean;
	bold: boolean | null;
	italic: boolean | null;
	numPr: Element | undefined;
};

class Styles {
	private readonly byId = new Map<string, Style>();

	constructor(root: Element | null) {
		for (const style of kids(root, "style")) {
			const id = attr(style, "styleId");
			if (!id || this.byId.has(id)) continue;
			const name = (attr(kid(style, "name"), "val") ?? "").trim().toLowerCase();
			const pPr = kid(style, "pPr");
			const rPr = kid(style, "rPr");
			const named = /^heading ([1-9])$/.exec(name);
			this.byId.set(id, {
				basedOn: attr(kid(style, "basedOn"), "val"),
				heading: named ? Number(named[1]) : outlineHeading(pPr),
				isTitle: name === "title",
				bold: kid(rPr, "b") ? isOn(kid(rPr, "b")) : null,
				italic: kid(rPr, "i") ? isOn(kid(rPr, "i")) : null,
				numPr: kid(pPr, "numPr"),
			});
		}
	}

	/** The first value `pick` finds up the style's `basedOn` chain, bounded against loops. */
	private find<T>(styleId: string | null, pick: (s: Style) => T | null | undefined): T | null {
		let id = styleId;
		for (let depth = 0; id && depth < 16; depth++) {
			const style = this.byId.get(id);
			if (!style) return null;
			const value = pick(style);
			if (value !== null && value !== undefined) return value;
			id = style.basedOn;
		}
		return null;
	}

	heading = (id: string | null) => this.find(id, (s) => s.heading);
	isTitle = (id: string | null) => this.find(id, (s) => (s.isTitle ? true : null)) ?? false;
	bold = (id: string | null) => this.find(id, (s) => s.bold) ?? false;
	italic = (id: string | null) => this.find(id, (s) => s.italic) ?? false;
	numPr = (id: string | null) => this.find(id, (s) => s.numPr);
}

/** Heading 1-6 from an outline level (0-based; 9 is body text). */
function outlineHeading(pPr: Element | undefined): number | null {
	const level = Number.parseInt(attr(kid(pPr, "outlineLvl"), "val") ?? "", 10);
	return level >= 0 && level <= 5 ? level + 1 : null;
}

type ListLevel = { ordered: boolean; start: number };

class Numbering {
	private readonly abstracts = new Map<string, Map<number, ListLevel>>();
	private readonly nums = new Map<string, { abstractId: string; starts: Map<number, number> }>();

	constructor(root: Element | null) {
		for (const abs of kids(root, "abstractNum")) {
			const id = attr(abs, "abstractNumId");
			if (!id) continue;
			const levels = new Map<number, ListLevel>();
			for (const lvl of kids(abs, "lvl")) {
				const ilvl = Number.parseInt(attr(lvl, "ilvl") ?? "", 10);
				const format = (attr(kid(lvl, "numFmt"), "val") ?? "decimal").toLowerCase();
				const start = Number.parseInt(attr(kid(lvl, "start"), "val") ?? "1", 10);
				if (Number.isInteger(ilvl))
					levels.set(ilvl, {
						ordered: format !== "bullet" && format !== "none",
						start: Number.isFinite(start) ? start : 1,
					});
			}
			this.abstracts.set(id, levels);
		}
		for (const num of kids(root, "num")) {
			const id = attr(num, "numId");
			const abstractId = attr(kid(num, "abstractNumId"), "val");
			if (!id || !abstractId) continue;
			const starts = new Map<number, number>();
			for (const override of kids(num, "lvlOverride")) {
				const ilvl = Number.parseInt(attr(override, "ilvl") ?? "", 10);
				const start = Number.parseInt(attr(kid(override, "startOverride"), "val") ?? "", 10);
				if (Number.isInteger(ilvl) && Number.isFinite(start)) starts.set(ilvl, start);
			}
			this.nums.set(id, { abstractId, starts });
		}
	}

	level(numId: string, ilvl: number): ListLevel {
		const num = this.nums.get(numId);
		const level = num ? this.abstracts.get(num.abstractId)?.get(ilvl) : undefined;
		const start = num?.starts.get(ilvl) ?? level?.start ?? 1;
		return { ordered: level?.ordered ?? false, start };
	}
}

type Note = { kind: "fn" | "en"; body: Element };
type OpenList = { el: HTMLElement; level: number; numId: string; lastItem: HTMLElement | null };
type Heading = { level: number; id: string; el: HTMLElement };

/** Writes the document body as HTML the converter reads, node by node. */
class DocxWriter {
	readonly headings: Heading[] = [];
	readonly segments: HTMLElement[] = [];
	titleText = "";
	private lists: OpenList[] = [];
	private readonly counters = new Map<string, number>();
	private readonly noteOrder: { key: string; note: Note }[] = [];
	private readonly noteLabels = new Map<string, string>();
	private readonly noteCount = { fn: 0, en: 0 };
	private pendingBreak = true;
	private inNotes = false;
	private generated = 0;
	private paragraphs = 0;

	constructor(
		private readonly doc: Document,
		private readonly styles: Styles,
		private readonly numbering: Numbering,
		private readonly rels: Map<string, Relationship>,
		private readonly notes: Map<string, Note>,
		private readonly deadline: ImportDeadline,
	) {}

	body(body: Element, into: Element): void {
		this.blocks(body, into);
		this.closeLists();
		this.inNotes = true;
		for (let i = 0; i < this.noteOrder.length; i++) {
			const { key, note } = this.noteOrder[i];
			const aside = this.el("aside", into);
			aside.setAttribute("role", note.kind === "fn" ? "doc-footnote" : "doc-endnote");
			aside.id = `docx-${key}`;
			this.blocks(note.body, aside);
			this.closeLists();
		}
	}

	private blocks(container: Element, into: Element): void {
		for (const child of Array.from(container.children)) {
			switch (child.localName) {
				case "p":
					this.paragraph(child, into);
					break;
				case "tbl":
					this.closeLists();
					this.table(child, into);
					break;
				case "sdt":
					this.blocks(kid(child, "sdtContent") ?? child, into);
					break;
				case "customXml":
				case "ins":
				case "moveTo":
				case "smartTag":
					this.blocks(child, into);
					break;
				case "AlternateContent": {
					const choice = kid(child, "Choice");
					if (choice) this.blocks(choice, into);
					break;
				}
			}
		}
	}

	private paragraph(p: Element, into: Element): void {
		if (++this.paragraphs % 200 === 0) this.deadline.check();
		const pPr = kid(p, "pPr");
		const styleId = attr(kid(pPr, "pStyle"), "val");
		if (isOn(kid(pPr, "pageBreakBefore"))) this.pendingBreak = true;
		const level = outlineHeading(pPr) ?? this.styles.heading(styleId);
		const isTitle = !level && this.styles.isTitle(styleId);
		const numPr = level ? undefined : (kid(pPr, "numPr") ?? this.styles.numPr(styleId));
		const numId = attr(kid(numPr, "numId"), "val");
		if (numId && numId !== "0") {
			const ilvl = Number.parseInt(attr(kid(numPr, "ilvl"), "val") ?? "0", 10);
			this.listItem(p, numId, Number.isInteger(ilvl) ? ilvl : 0, into);
		} else {
			this.closeLists();
			if (level || isTitle) this.heading(p, Math.min(level ?? 1, 6), !!isTitle, into);
			else this.plain(p, into);
		}
		const section = kid(pPr, "sectPr");
		if (section && attr(kid(section, "type"), "val") !== "continuous") this.pendingBreak = true;
	}

	private heading(p: Element, level: number, isTitle: boolean, into: Element): void {
		const h = this.el(`h${level}`, into);
		this.inline(p, h);
		const text = oneLine(h.textContent);
		if (!text && !h.querySelector("img")) {
			h.remove();
			return;
		}
		this.mark(h);
		if (this.inNotes) return;
		if (isTitle) this.titleText ||= text;
		else this.headings.push({ level, id: this.idOf(h), el: h });
	}

	/** A paragraph that holds only pictures becomes a figure; an empty one is left out. */
	private plain(p: Element, into: Element): void {
		const out = this.el("p", into);
		this.inline(p, out);
		if (oneLine(out.textContent)) {
			this.mark(out);
			return;
		}
		const images = Array.from(out.querySelectorAll("img"));
		out.remove();
		for (const img of images) {
			const figure = this.el("figure", into);
			figure.appendChild(img);
			this.mark(figure);
		}
	}

	private listItem(p: Element, numId: string, ilvl: number, into: Element): void {
		const level = Math.min(Math.max(ilvl, 0), MAX_LIST_LEVEL);
		while (this.lists.length) {
			const top = this.lists[this.lists.length - 1];
			if (top.level > level || (top.level === level && top.numId !== numId)) this.lists.pop();
			else break;
		}
		const key = `${numId}:${level}`;
		const { ordered, start } = this.numbering.level(numId, level);
		const number = (this.counters.get(key) ?? start - 1) + 1;
		this.counters.set(key, number);
		for (let deeper = level + 1; deeper <= MAX_LIST_LEVEL; deeper++)
			this.counters.delete(`${numId}:${deeper}`);

		let top = this.lists[this.lists.length - 1];
		if (!top || top.level < level) {
			const parent = top?.lastItem ?? into;
			const list = this.el(ordered ? "ol" : "ul", parent);
			if (ordered && number !== 1) list.setAttribute("start", String(number));
			if (!top) this.mark(list);
			top = { el: list, level, numId, lastItem: null };
			this.lists.push(top);
		}
		const li = this.el("li", top.el);
		this.inline(p, li);
		top.lastItem = li;
	}

	private closeLists(): void {
		this.lists = [];
	}

	/** Each row and cell kept, a merged cell's continuation left empty; cell text runs on line by line. */
	private table(tbl: Element, into: Element): void {
		const table = this.el("table", into);
		this.mark(table);
		for (const row of descendants(tbl, "tr", new Set(["tbl", "del", "txbxContent"]))) {
			const tr = this.el("tr", table);
			const header = isOn(kid(kid(row, "trPr"), "tblHeader"));
			for (const cell of descendants(row, "tc", new Set(["tbl", "del", "txbxContent"]))) {
				const tcPr = kid(cell, "tcPr");
				const td = this.el(header ? "th" : "td", tr);
				const span = Number.parseInt(attr(kid(tcPr, "gridSpan"), "val") ?? "", 10);
				if (span > 1) td.setAttribute("colspan", String(span));
				const merge = kid(tcPr, "vMerge");
				if (merge && (attr(merge, "val") ?? "continue") === "continue") continue;
				let first = true;
				for (const p of descendants(cell, "p", new Set(["del", "moveFrom", "txbxContent"]))) {
					const line = this.doc.createElement("span");
					this.inline(p, line);
					if (!oneLine(line.textContent) && !line.querySelector("img")) continue;
					if (!first) this.el("br", td);
					td.appendChild(line);
					first = false;
				}
			}
		}
	}

	private inline(container: Element, into: Element): void {
		for (const child of Array.from(container.children)) {
			switch (child.localName) {
				case "r":
					this.run(child, into);
					break;
				case "hyperlink":
					this.link(child, into);
					break;
				case "sdt":
					this.inline(kid(child, "sdtContent") ?? child, into);
					break;
				case "ins":
				case "moveTo":
				case "smartTag":
				case "customXml":
				case "fldSimple":
				case "bdo":
				case "dir":
					this.inline(child, into);
					break;
				case "AlternateContent": {
					const choice = kid(child, "Choice");
					if (choice) this.inline(choice, into);
					break;
				}
			}
		}
	}

	private link(link: Element, into: Element): void {
		const rel = this.rels.get(attr(link, "id") ?? "");
		if (!rel?.external || !/^https?:\/\//i.test(rel.target)) {
			this.inline(link, into);
			return;
		}
		const a = this.el("a", into);
		a.setAttribute("href", rel.target);
		this.inline(link, a);
	}

	private run(r: Element, into: Element): void {
		const rPr = kid(r, "rPr");
		const charStyle = attr(kid(rPr, "rStyle"), "val");
		const bold = kid(rPr, "b") ? isOn(kid(rPr, "b")) : this.styles.bold(charStyle);
		const italic = kid(rPr, "i") ? isOn(kid(rPr, "i")) : this.styles.italic(charStyle);
		const strike = isOn(kid(rPr, "strike")) || isOn(kid(rPr, "dstrike"));
		const vertical = attr(kid(rPr, "vertAlign"), "val");
		let target: Element = into;
		const wrap = (tag: string) => {
			target = this.el(tag, target);
		};
		if (vertical === "superscript") wrap("sup");
		else if (vertical === "subscript") wrap("sub");
		if (strike) wrap("s");
		if (italic) wrap("em");
		if (bold) wrap("strong");
		const outer = target === into ? null : (into.lastChild as Element);
		this.runContent(r, target);
		if (outer && !outer.textContent && !outer.querySelector("img, br")) outer.remove();
	}

	private runContent(r: Element, into: Element): void {
		for (const child of Array.from(r.children)) {
			switch (child.localName) {
				case "t":
					into.appendChild(this.doc.createTextNode(child.textContent ?? ""));
					break;
				case "tab":
				case "ptab":
					into.appendChild(this.doc.createTextNode(" "));
					break;
				case "noBreakHyphen":
					into.appendChild(this.doc.createTextNode("-"));
					break;
				case "br":
				case "cr":
					if (attr(child, "type") === "page") this.pendingBreak = true;
					else this.el("br", into);
					break;
				case "drawing":
					for (const blip of descendants(child, "blip", new Set(["txbxContent"])))
						this.image(attr(blip, "embed"), docPrOf(child), into);
					break;
				case "pict":
					for (const data of descendants(child, "imagedata", new Set(["textbox"])))
						this.image(attr(data, "id"), attr(data, "title") ?? "", into);
					break;
				case "footnoteReference":
					this.noteRef("fn", attr(child, "id"), into);
					break;
				case "endnoteReference":
					this.noteRef("en", attr(child, "id"), into);
					break;
				case "AlternateContent": {
					const choice = kid(child, "Choice");
					if (choice) this.runContent(choice, into);
					break;
				}
			}
		}
	}

	private image(relId: string | null, alt: string, into: Element): void {
		const rel = this.rels.get(relId ?? "");
		if (!rel || rel.external) return;
		const img = this.el("img", into);
		img.setAttribute("src", rel.target);
		img.setAttribute("alt", alt);
	}

	private noteRef(kind: "fn" | "en", id: string | null, into: Element): void {
		const key = `${kind}-${id}`;
		const note = this.notes.get(key);
		if (!note) return;
		let label = this.noteLabels.get(key);
		if (!label) {
			label = String(++this.noteCount[kind]);
			this.noteLabels.set(key, label);
			this.noteOrder.push({ key, note });
		}
		const a = this.el("a", into);
		a.setAttribute("href", `#docx-${key}`);
		a.setAttribute("role", "doc-noteref");
		a.textContent = label;
	}

	/** The block that opens a page-broken segment, for a document without headings. */
	private mark(el: HTMLElement): void {
		if (!this.pendingBreak || this.inNotes || this.lists.length > 1) return;
		this.pendingBreak = false;
		this.idOf(el);
		this.segments.push(el);
	}

	private idOf(el: HTMLElement): string {
		if (!el.id) el.id = `docx-${++this.generated}`;
		return el.id;
	}

	private el(tag: string, into: Node): HTMLElement {
		const out = this.doc.createElement(tag);
		into.appendChild(out);
		return out;
	}
}

function docPrOf(drawing: Element): string {
	const docPr = descendants(drawing, "docPr")[0];
	return attr(docPr, "descr") ?? attr(docPr, "title") ?? "";
}

const relOfType = (rels: Map<string, Relationship>, suffix: string) =>
	[...rels.values()].find((r) => !r.external && r.type.endsWith(`/${suffix}`));

async function readNotes(
	pkg: DocxPackage,
	rels: Map<string, Relationship>,
): Promise<Map<string, Note>> {
	const notes = new Map<string, Note>();
	for (const [kind, type, element] of [
		["fn", "footnotes", "footnote"],
		["en", "endnotes", "endnote"],
	] as const) {
		const rel = relOfType(rels, type);
		const root = rel ? await pkg.xml(rel.target) : null;
		for (const note of kids(root, element)) {
			const noteType = attr(note, "type");
			if (noteType && noteType !== "normal") continue;
			const id = attr(note, "id");
			if (id) notes.set(`${kind}-${id}`, { kind, body: note });
		}
	}
	return notes;
}

type DocxMeta = { title: string | null; author: string | null; language: string | null };

async function readMeta(pkg: DocxPackage, rootRels: Map<string, Relationship>) {
	const core = relOfType(rootRels, "core-properties");
	const root = await pkg.xml(core?.target ?? "docProps/core.xml");
	const text = (name: string) => oneLine(kid(root, name)?.textContent) || null;
	return {
		title: text("title"),
		author: text("creator"),
		language: text("language"),
	} satisfies DocxMeta;
}

/** The package thumbnail, else the document's first picture by its media name. */
function coverPath(pkg: DocxPackage, rootRels: Map<string, Relationship>, docPath: string) {
	const thumbnail = relOfType(rootRels, "thumbnail");
	if (thumbnail && pkg.entry(thumbnail.target) && RASTER_IMAGE.test(thumbnail.target))
		return thumbnail.target;
	const media = `${docPath.slice(0, docPath.lastIndexOf("/") + 1)}media/`.toLowerCase();
	const pictures = pkg
		.paths()
		.filter((p) => p.toLowerCase().startsWith(media) && RASTER_IMAGE.test(p))
		.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
	return pictures[0] ?? null;
}

function partImages(pkg: DocxPackage): ImageSource {
	return {
		declaredSize: (key) => pkg.entry(key)?.size ?? null,
		getBlob: async (key) => {
			const bytes = await pkg.bytes(key);
			if (!bytes) return null;
			return new Blob([bytes as Uint8Array<ArrayBuffer>], { type: sniffImageType(bytes) ?? "" });
		},
	};
}

/** A cover is cosmetic: one that cannot be read leaves the book without it. */
async function coverOf(source: ImageSource, key: string | null): Promise<string | null> {
	if (!key) return null;
	try {
		if ((source.declaredSize(key) ?? 0) > MAX_IMAGE_BYTES) return null;
		const blob = await source.getBlob(key);
		return blob ? await blobToDataUrl(await normalizeCover(blob)) : null;
	} catch {
		return null;
	}
}

async function mainPart(pkg: DocxPackage) {
	const rootRels = await pkg.rels("");
	const docPath = relOfType(rootRels, "officeDocument")?.target ?? "word/document.xml";
	if (!pkg.entry(docPath)) throw new Error("IMPORT_DAMAGED");
	return { rootRels, docPath };
}

type DocxContext = {
	fileName: string;
	original: { bytes: ArrayBuffer; extension: string };
	domParser: DomParserLike;
	prepare: PrepareImage;
	deadline: ImportDeadline;
};

async function parseDocx(pkg: DocxPackage, ctx: DocxContext): Promise<BookPayload> {
	const { rootRels, docPath } = await mainPart(pkg);
	const docRels = await pkg.rels(docPath);
	const part = async (type: string) => {
		const rel = relOfType(docRels, type);
		return rel ? pkg.xml(rel.target) : null;
	};
	const styles = new Styles(await part("styles"));
	const numbering = new Numbering(await part("numbering"));
	const notes = await readNotes(pkg, docRels);
	const root = await pkg.xml(docPath);
	const body = kid(root, "body");
	if (!root || root.localName !== "document" || !body) throw new Error("IMPORT_DAMAGED");
	ctx.deadline.check();

	const doc = blankDocument(ctx.domParser);
	const writer = new DocxWriter(doc.doc, styles, numbering, docRels, notes, ctx.deadline);
	writer.body(body, doc.doc.body);
	const meta = await readMeta(pkg, rootRels);
	const images = new ImageStore(partImages(pkg), ctx.prepare, true, BLOB_IMAGE_LIMITS);
	const converted = await convertDocument(doc, {
		toc: tableOfContents(writer),
		deadline: ctx.deadline,
		images,
	});
	const coverImage = await coverOf(partImages(pkg), coverPath(pkg, rootRels, docPath));
	return {
		...documentPayload(converted, {
			title: meta.title ?? (writer.titleText || titleFromFileName(ctx.fileName)),
			author: meta.author,
			language: meta.language,
			coverImage,
			fileFormat: "docx",
			original: ctx.original,
		}),
		images: converted.images.length > 0 ? converted.images : null,
		imageAnchors: converted.imageAnchors.length > 0 ? converted.imageAnchors : null,
	};
}

function headingTitle(heading: HTMLElement): string {
	const copy = heading.cloneNode(true) as HTMLElement;
	for (const ref of Array.from(copy.querySelectorAll('[role="doc-noteref"]'))) ref.remove();
	return oneLine(copy.textContent);
}

/**
 * Chapters at the headings (Heading 1, with Heading 2 and 3 nested below it),
 * else at the page breaks, each titled by the line that opens it.
 */
function tableOfContents(writer: DocxWriter): { title: string; level: number; id: string }[] {
	const headings = writer.headings.filter((h) => h.level <= 3);
	if (headings.length > 0)
		return headings.map((h) => ({ title: headingTitle(h.el), level: h.level, id: h.id }));
	if (writer.segments.length < 2) return [];
	return writer.segments.map((el) => {
		const line = oneLine(el.textContent);
		return {
			title: line.length > BREAK_TITLE_CHARS ? `${line.slice(0, BREAK_TITLE_CHARS - 1)}…` : line,
			level: 1,
			id: el.id,
		};
	});
}

/** Title, author and cover for a folder scan, without reading the text; throws on a file `parse` would refuse. */
export async function probeDocx(
	bytes: ArrayBuffer,
	fileName: string,
	domParser: DomParserLike = new DOMParser(),
): Promise<{ title: string; author: string | null; coverImage: string | null }> {
	const pkg = await openPackage(bytes, domParser);
	const { rootRels, docPath } = await mainPart(pkg);
	const meta = await readMeta(pkg, rootRels);
	const coverImage = await coverOf(partImages(pkg), coverPath(pkg, rootRels, docPath));
	return { title: meta.title ?? titleFromFileName(fileName), author: meta.author, coverImage };
}
