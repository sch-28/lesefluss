import { BOOK_DESCRIPTION_MAX } from "@lesefluss/core";
import { bytesSource } from "../comic/archive";
import { blankDocument, convertDocument, documentPayload } from "../convert/document";
import { blobToDataUrl, type ImageSource, ImageStore } from "../convert/image-store";
import type { BookPayload, DomParserLike, Parser, PrepareImage } from "../types";
import { normalizeCover } from "../utils/cover-image";
import { titleFromFileName } from "../utils/file-format";
import { BLOB_IMAGE_LIMITS, MAX_IMAGE_BYTES, prepareImage } from "../utils/image-analysis";
import { assertDocumentWithinLimit, ImportDeadline } from "../utils/import-limits";
import { assertBytes } from "../utils/raw-input";
import { parseBookXml } from "../utils/untrusted-xml";
import { readZipDirectory, readZipEntry, withZipErrors, type ZipEntry } from "../utils/zip";
import { canParseFb2 } from "./matchers";

/** One embedded picture past this, decoded, refuses the book: no FB2 cover or plate is near it. */
export const MAX_FB2_BINARY_BYTES = 16 * 1024 * 1024;

const ZIP_ERRORS = {
	damaged: "IMPORT_DAMAGED",
	encrypted: "IMPORT_PASSWORD",
	unsupported: "IMPORT_DAMAGED",
};
const NOTE_BODIES = new Set(["notes", "comments", "footnotes"]);

/**
 * The book-format FB2 importer, for a plain `.fb2` and a zipped one (`.fbz`,
 * `.fb2.zip`). The file is untrusted XML: a DOCTYPE or entity declaration is
 * refused unparsed (`IMPORT_UNSAFE_XML`), as are deep nesting
 * (`IMPORT_TOO_DEEP`) and a cut-off or malformed file (`IMPORT_DAMAGED`).
 */
export const fb2FormatParser: Parser = {
	id: "fb2-format",
	canParse: canParseFb2,
	async parse(input, _onProgress, options): Promise<BookPayload> {
		assertBytes(input);
		const zipped = isZip(new Uint8Array(input.bytes));
		const xml = zipped ? await unzipFb2(input.bytes) : new Uint8Array(input.bytes);
		if (!xml) throw new Error("IMPORT_DAMAGED");
		return parseFb2(xml, {
			fileName: input.fileName,
			original: { bytes: input.bytes, extension: zipped ? "fbz" : "fb2" },
			domParser: options?.domParser?.() ?? new DOMParser(),
			prepare: options?.prepareImage ?? prepareImage,
			deadline: new ImportDeadline(options?.bookFormat?.now),
		});
	},
};

export const isZip = (bytes: Uint8Array) =>
	bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;

/** The archive's one `*.fb2` entry; none, or more than one, is not a zipped FB2. */
export function fb2EntryOf(entries: readonly ZipEntry[]): ZipEntry | null {
	const found = entries.filter((e) => /\.fb2$/i.test(e.name) && !e.name.endsWith("/"));
	return found.length === 1 ? found[0] : null;
}

/** The FB2 inside a zip, or null when the zip does not hold exactly one. */
export async function unzipFb2(bytes: ArrayBuffer): Promise<Uint8Array | null> {
	return withZipErrors(ZIP_ERRORS, async () => {
		const source = bytesSource(bytes);
		const entry = fb2EntryOf(await readZipDirectory(source));
		if (!entry) return null;
		assertDocumentWithinLimit(entry.size);
		return readZipEntry(source, entry);
	});
}

/** The pictures an FB2 or zipped FB2 embeds, by the key its import anchored them under. */
export async function fb2ImageSource(bytes: ArrayBuffer): Promise<ImageSource> {
	const xml = isZip(new Uint8Array(bytes)) ? await unzipFb2(bytes) : new Uint8Array(bytes);
	if (!xml) throw new Error("IMPORT_DAMAGED");
	assertDocumentWithinLimit(xml.byteLength);
	return binarySource(readBinaries(readFb2Root(xml, new DOMParser())));
}

type Fb2Context = {
	fileName: string;
	original: { bytes: ArrayBuffer; extension: string };
	domParser: DomParserLike;
	prepare: PrepareImage;
	deadline: ImportDeadline;
};

export async function parseFb2(bytes: Uint8Array, ctx: Fb2Context): Promise<BookPayload> {
	assertDocumentWithinLimit(bytes.byteLength);
	const root = readFb2Root(bytes, ctx.domParser);
	ctx.deadline.check();
	const meta = readMeta(root, ctx.fileName);
	const binaries = readBinaries(root);
	const doc = blankDocument(ctx.domParser);
	const toc = writeBodies(root, doc.doc);
	const images = new ImageStore(binarySource(binaries), ctx.prepare, true, BLOB_IMAGE_LIMITS);
	const converted = await convertDocument(doc, { toc, deadline: ctx.deadline, images });
	const coverImage = meta.coverKey ? await coverOf(binarySource(binaries), meta.coverKey) : null;
	return {
		...documentPayload(converted, {
			title: meta.title,
			author: meta.author,
			language: meta.language,
			seriesName: meta.seriesName,
			seriesIndex: meta.seriesIndex,
			description: meta.description,
			coverImage,
			fileFormat: "fb2",
			original: ctx.original,
		}),
		images: converted.images.length > 0 ? converted.images : null,
		imageAnchors: converted.imageAnchors.length > 0 ? converted.imageAnchors : null,
	};
}

/** The parsed `<FictionBook>` element, after the untrusted-XML checks. */
function readFb2Root(bytes: Uint8Array, domParser: DomParserLike): Element {
	const root = parseBookXml(bytes, domParser);
	if (root.localName !== "FictionBook") throw new Error("IMPORT_DAMAGED");
	return root;
}

const childrenNamed = (el: Element | undefined, name: string): Element[] =>
	el ? Array.from(el.children).filter((c) => c.localName === name) : [];
const firstNamed = (el: Element | undefined, name: string): Element | undefined =>
	childrenNamed(el, name)[0];
const oneLine = (value: string | null | undefined) => (value ?? "").replace(/\s+/g, " ").trim();

/** `l:href`, `xlink:href` or a bare `href`: FB2 files bind the XLink namespace to any prefix. */
function hrefOf(el: Element): string {
	for (const attr of Array.from(el.attributes))
		if (attr.name === "href" || attr.name.endsWith(":href")) return attr.value.trim();
	return "";
}

type Fb2Meta = {
	title: string;
	author: string | null;
	language: string | null;
	seriesName: string | null;
	seriesIndex: number | null;
	coverKey: string | null;
	description: string | null;
};

function readMeta(root: Element, fileName: string): Fb2Meta {
	const info = firstNamed(firstNamed(root, "description"), "title-info");
	const authors = childrenNamed(info, "author")
		.map((a) => {
			const parts = ["first-name", "middle-name", "last-name"].map((n) =>
				oneLine(firstNamed(a, n)?.textContent),
			);
			return oneLine(parts.join(" ")) || oneLine(firstNamed(a, "nickname")?.textContent);
		})
		.filter(Boolean);
	const sequence = firstNamed(info, "sequence");
	const seriesName = oneLine(sequence?.getAttribute("name")) || null;
	const number = Number.parseFloat(sequence?.getAttribute("number") ?? "");
	const annotation = Array.from(firstNamed(info, "annotation")?.children ?? [])
		.map((p) => oneLine(p.textContent))
		.filter(Boolean);
	const cover = firstNamed(firstNamed(info, "coverpage"), "image");
	return {
		title: oneLine(firstNamed(info, "book-title")?.textContent) || titleFromFileName(fileName),
		author: authors.length > 0 ? authors.join(", ") : null,
		language: oneLine(firstNamed(info, "lang")?.textContent) || null,
		seriesName,
		seriesIndex: seriesName && Number.isFinite(number) && number >= 0 ? number : null,
		description: annotation.join("\n").slice(0, BOOK_DESCRIPTION_MAX).trim() || null,
		coverKey: cover ? localKey(hrefOf(cover)) : null,
	};
}

/** The binary id an internal `#id` reference names; null for anything outside the file. */
function localKey(href: string): string | null {
	return href.startsWith("#") && href.length > 1 ? href.slice(1) : null;
}

type Binary = { type: string; base64: string };

function readBinaries(root: Element): Map<string, Binary> {
	const out = new Map<string, Binary>();
	for (const el of childrenNamed(root, "binary")) {
		const id = el.getAttribute("id");
		if (!id || out.has(id)) continue;
		const base64 = (el.textContent ?? "").replace(/\s+/g, "");
		if (decodedSize(base64) > MAX_FB2_BINARY_BYTES) throw new Error("IMPORT_IMAGE_TOO_LARGE");
		out.set(id, { type: el.getAttribute("content-type") ?? "", base64 });
	}
	return out;
}

const decodedSize = (base64: string) => Math.floor((base64.length * 3) / 4);

function binarySource(binaries: Map<string, Binary>): ImageSource {
	return {
		declaredSize: (key) => {
			const binary = binaries.get(key);
			return binary ? decodedSize(binary.base64) : null;
		},
		getBlob: async (key) => {
			const binary = binaries.get(key);
			if (!binary) return null;
			const raw = atob(binary.base64);
			const bytes = new Uint8Array(raw.length);
			for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
			return new Blob([bytes], { type: binary.type });
		},
	};
}

/** A cover is cosmetic: one that cannot be read leaves the book without it. */
async function coverOf(source: ImageSource, key: string): Promise<string | null> {
	try {
		if ((source.declaredSize(key) ?? 0) > MAX_IMAGE_BYTES) return null;
		const blob = await source.getBlob(key);
		return blob ? await blobToDataUrl(await normalizeCover(blob)) : null;
	} catch {
		return null;
	}
}

type TocEntry = { title: string; level: number; id: string };

/**
 * Writes every body into `doc` as HTML the converter reads: sections with
 * headings, poems as verse, epigraphs, and the notes bodies as footnotes the
 * text's note links point at. Returns the table of contents, one entry per
 * titled section.
 */
function writeBodies(root: Element, doc: Document): TocEntry[] {
	const writer = new Fb2Writer(doc);
	const bodies = childrenNamed(root, "body");
	const notes = bodies.filter((b) => NOTE_BODIES.has(b.getAttribute("name") ?? ""));
	for (const body of notes) writer.collectNoteIds(body);
	for (const body of bodies) if (!notes.includes(body)) writer.body(body, doc.body);
	for (const body of notes) writer.notes(body, doc.body);
	return writer.toc;
}

class Fb2Writer {
	readonly toc: TocEntry[] = [];
	private readonly noteIds = new Set<string>();
	private readonly usedIds = new Set<string>();
	private generated = 0;

	constructor(private readonly doc: Document) {}

	collectNoteIds(body: Element): void {
		for (const section of body.getElementsByTagName("*"))
			if (section.localName === "section" && section.getAttribute("id"))
				this.noteIds.add(section.getAttribute("id") as string);
	}

	body(body: Element, into: Element): void {
		for (const child of Array.from(body.children)) {
			if (child.localName === "title") this.heading(child, 1, into);
			else if (child.localName === "section") this.section(child, 1, into);
			else this.block(child, into);
		}
	}

	notes(body: Element, into: Element): void {
		for (const section of body.getElementsByTagName("*")) {
			const id = section.getAttribute("id");
			if (section.localName !== "section" || !id || this.usedIds.has(id)) continue;
			this.usedIds.add(id);
			const aside = this.el("aside", into);
			aside.setAttribute("role", "doc-footnote");
			aside.id = id;
			for (const child of Array.from(section.children))
				if (child.localName !== "title" && child.localName !== "section") this.block(child, aside);
		}
	}

	private section(section: Element, depth: number, into: Element): void {
		const out = this.el("section", into);
		out.id = this.idFor(section);
		for (const child of Array.from(section.children)) {
			if (child.localName === "title") {
				const title = oneLine(
					childrenNamed(child, "p")
						.map((p) => p.textContent)
						.join(" "),
				);
				if (title) this.toc.push({ title, level: depth, id: out.id });
				this.heading(child, depth, out);
			} else if (child.localName === "section") this.section(child, depth + 1, out);
			else this.block(child, out);
		}
	}

	private idFor(el: Element): string {
		const own = el.getAttribute("id");
		if (own && !this.usedIds.has(own)) {
			this.usedIds.add(own);
			return own;
		}
		let id: string;
		do id = `fb2-${++this.generated}`;
		while (this.usedIds.has(id));
		this.usedIds.add(id);
		return id;
	}

	/** A title's paragraphs as one heading, a line each. */
	private heading(title: Element, depth: number, into: Element): void {
		const h = this.el(`h${Math.min(Math.max(depth, 1), 6)}`, into);
		let first = true;
		for (const p of Array.from(title.children)) {
			if (p.localName !== "p") continue;
			if (!first) this.el("br", h);
			this.inline(p, h);
			first = false;
		}
	}

	private block(el: Element, into: Element): void {
		switch (el.localName) {
			case "p":
				this.inline(el, this.el("p", into));
				return;
			case "subtitle":
			case "text-author":
			case "date": {
				const p = this.el("p", into);
				this.inline(el, el.localName === "subtitle" ? this.el("strong", p) : this.el("em", p));
				return;
			}
			case "empty-line":
				this.el("br", into);
				return;
			case "epigraph": {
				const quote = this.el("blockquote", into);
				quote.setAttribute("epub:type", "epigraph");
				this.blocks(el, quote);
				return;
			}
			case "cite":
				this.blocks(el, this.el("blockquote", into));
				return;
			case "poem":
				this.poem(el, into);
				return;
			case "image":
				this.image(el, this.el("figure", into));
				return;
			case "table":
				this.table(el, into);
				return;
			case "title":
				this.blocks(el, this.el("div", into));
				return;
			case "section":
				this.blocks(el, this.el("div", into));
				return;
			default:
				this.blocks(el, into);
		}
	}

	private blocks(el: Element, into: Element): void {
		for (const child of Array.from(el.children)) this.block(child, into);
	}

	private poem(poem: Element, into: Element): void {
		const out = this.el("div", into);
		out.className = "poem";
		for (const child of Array.from(poem.children)) {
			if (child.localName === "stanza") {
				const stanza = this.el("div", out);
				stanza.className = "stanza";
				for (const line of Array.from(child.children)) {
					if (line.localName === "v") this.inline(line, this.el("p", stanza));
					else if (line.localName === "title" || line.localName === "subtitle")
						this.inline(line, this.el("p", stanza));
				}
			} else if (child.localName === "title") {
				for (const p of childrenNamed(child, "p")) this.inline(p, this.el("p", out));
			} else this.block(child, out);
		}
	}

	private table(table: Element, into: Element): void {
		const out = this.el("table", into);
		for (const row of childrenNamed(table, "tr")) {
			const tr = this.el("tr", out);
			for (const cell of Array.from(row.children)) {
				if (cell.localName !== "td" && cell.localName !== "th") continue;
				const td = this.el(cell.localName, tr);
				for (const span of ["colspan", "rowspan"]) {
					const value = cell.getAttribute(span);
					if (value) td.setAttribute(span, value);
				}
				this.inline(cell, td);
			}
		}
	}

	private image(el: Element, into: Element): void {
		const key = localKey(hrefOf(el));
		if (!key) return;
		const img = this.el("img", into);
		img.setAttribute("src", key);
		img.setAttribute("alt", el.getAttribute("alt") ?? el.getAttribute("title") ?? "");
	}

	private inline(from: Element, into: Element): void {
		for (const node of Array.from(from.childNodes)) {
			if (node.nodeType === 3) {
				into.appendChild(this.doc.createTextNode(node.textContent ?? ""));
				continue;
			}
			if (node.nodeType !== 1) continue;
			const el = node as Element;
			switch (el.localName) {
				case "strong":
					this.inline(el, this.el("strong", into));
					break;
				case "emphasis":
					this.inline(el, this.el("em", into));
					break;
				case "strikethrough":
					this.inline(el, this.el("s", into));
					break;
				case "sub":
				case "sup":
				case "code":
					this.inline(el, this.el(el.localName, into));
					break;
				case "a":
					this.link(el, into);
					break;
				case "image":
					this.image(el, into);
					break;
				default:
					this.inline(el, into);
			}
		}
	}

	private link(el: Element, into: Element): void {
		const href = hrefOf(el);
		const local = localKey(href);
		if (!local && !/^https?:\/\//i.test(href)) {
			this.inline(el, into);
			return;
		}
		const a = this.el("a", into);
		a.setAttribute("href", href);
		if (local && (el.getAttribute("type") === "note" || this.noteIds.has(local)))
			a.setAttribute("role", "doc-noteref");
		this.inline(el, a);
	}

	private el(tag: string, into: Element): HTMLElement {
		const out = this.doc.createElement(tag);
		into.appendChild(out);
		return out;
	}
}

/** Title, author and cover for a folder scan; throws on a file `parseFb2` would refuse. */
export async function probeFb2(
	bytes: ArrayBuffer,
	fileName: string,
	domParser: DomParserLike = new DOMParser(),
): Promise<{ title: string; author: string | null; coverImage: string | null }> {
	const xml = isZip(new Uint8Array(bytes)) ? await unzipFb2(bytes) : new Uint8Array(bytes);
	if (!xml) throw new Error("IMPORT_DAMAGED");
	assertDocumentWithinLimit(xml.byteLength);
	const root = readFb2Root(xml, domParser);
	const meta = readMeta(root, fileName);
	const coverImage = meta.coverKey
		? await coverOf(binarySource(readBinaries(root)), meta.coverKey)
		: null;
	return { title: meta.title, author: meta.author, coverImage };
}
