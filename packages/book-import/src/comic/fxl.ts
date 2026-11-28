import type { PdfByteSource } from "../pdf/range";
import type { DomParserLike } from "../types";
import { ImportLimitError } from "../utils/import-limits";
import { COMIC_MAX_INFLATED_BYTES, type ComicArchive, isPageEntry } from "./archive";
import { type FixedLayoutPageSize, parseViewport, sanitizedPageHtml, viewportOf } from "./fxl-page";
import {
	entryIssue,
	readZipDirectory,
	readZipEntry,
	readZipEntryHead,
	ZIP_LIMITS,
	type ZipEntry,
} from "./zip";

/** Where a spine item asks to sit in a spread. */
export type PageSpreadHint = "left" | "right" | "center";

/**
 * A fixed-layout EPUB read as its pages: a picture page is its image entry, a
 * text page its page document, drawn from `pageHtml` in a sandboxed frame.
 */
export type FixedLayoutArchive = ComicArchive & {
	/** The spine's `page-progression-direction`, when it names one. */
	readonly direction: "ltr" | "rtl" | null;
	readonly spreadHints: readonly (PageSpreadHint | null)[];
	/** The package's first `dc:title`, `dc:creator` and `dc:language`, trimmed; null when absent. */
	readonly metadata: { title: string | null; creator: string | null; language: string | null };
	/** The text pages by index, each with its viewport size, or a stand-in for one that names none. */
	readonly textPages: ReadonlyMap<number, FixedLayoutPageSize>;
	/** A text page as a sanitized, self-contained document (see `sanitizedPageHtml`). */
	pageHtml(index: number): Promise<string>;
	/** The book's contents from its nav document, else its NCX, each entry at the first page of its target. */
	readonly outline: readonly FixedLayoutOutlineEntry[];
};

export type FixedLayoutOutlineEntry = { title: string; page: number };

const OUTLINE_MAX_ENTRIES = 2000;
const OUTLINE_TITLE_MAX_CHARS = 200;

const METADATA_MAX_CHARS = 500;

/** The container, the package and each page document are read whole; past this they are refused. */
export const FXL_XML_MAX_BYTES = 1024 * 1024;
/** All XML read for one book, together: page documents are a few hundred bytes each. */
export const FXL_XML_TOTAL_BYTES = 64 * 1024 * 1024;

const NOT_PAGES = "EPUB_FIXED_LAYOUT";
/** A text page that names no size, in neither its viewport nor the package: it fails when drawn. */
const UNSIZED = Symbol("unsized");
const UNSIZED_STAND_IN: FixedLayoutPageSize = { width: 600, height: 800 };
const XLINK = "http://www.w3.org/1999/xlink";
/** Elements that put something besides a picture on the page. */
const LIVE_CONTENT = "video,audio,canvas,iframe,object,embed,math,svg text,input,textarea,select";

/**
 * Opens a fixed-layout EPUB: the pages in spine order, a page document that
 * shows one picture and nothing else as that image, any other as a text page.
 * All XML is untrusted: a document declaring entities or an internal DTD
 * subset is refused unparsed. A text page without a viewport size is kept and
 * fails in `pageHtml`. Throws `EPUB_FIXED_LAYOUT` for a book with a page that
 * cannot be read (a picture page whose picture is not in the book), and the zip reader's own
 * errors for a damaged or oversized file. `deadline` is checked before each
 * page, so an import can give up on a book that takes too long.
 */
export async function openFixedLayoutArchive(
	source: PdfByteSource,
	domParser?: DomParserLike,
	deadline?: { check(): void },
): Promise<FixedLayoutArchive> {
	const parser = domParser ?? (typeof DOMParser === "function" ? new DOMParser() : null);
	if (!parser) throw new Error("A fixed-layout EPUB needs a DOMParser");
	const entries = await readZipDirectory(source);
	const byName = new Map(entries.map((entry) => [entry.name, entry]));
	let xmlBytes = 0;
	const readText = async (name: string) => {
		const entry = byName.get(name);
		if (!entry) throw new Error(NOT_PAGES);
		const issue = entryIssue(entry);
		xmlBytes += entry.size;
		if (
			issue === "IMPORT_TOO_LARGE" ||
			entry.size > FXL_XML_MAX_BYTES ||
			xmlBytes > FXL_XML_TOTAL_BYTES
		)
			throw new ImportLimitError("IMPORT_TOO_LARGE");
		if (issue) throw new Error(issue);
		return new TextDecoder().decode(await readZipEntry(source, entry));
	};
	const readXml = async (name: string) =>
		parseUntrusted(await readText(name), "application/xml", parser);
	// A page document is XHTML, but one with an HTML entity such as &nbsp; is only well-formed as HTML.
	const parsePageDocument = (text: string) =>
		parseUntrusted(text, "application/xhtml+xml", parser) ??
		parseUntrusted(text, "text/html", parser);
	const readPageDocument = async (name: string) => parsePageDocument(await readText(name));

	const container = await readXml("META-INF/container.xml");
	const opfPath = container
		? elementsNamed(container, "rootfile")
				.map((rootfile) => rootfile.getAttribute("full-path"))
				.find((path) => path && isInside(path))
		: null;
	if (!opfPath) throw new Error(NOT_PAGES);
	const opf = await readXml(opfPath);
	if (!opf) throw new Error(NOT_PAGES);

	const manifest = new Map<string, { path: string; mediaType: string }>();
	let navPath: string | null = null;
	for (const item of elementsNamed(opf, "item")) {
		const id = item.getAttribute("id");
		const path = resolvePath(opfPath, item.getAttribute("href"));
		if (id && path) manifest.set(id, { path, mediaType: item.getAttribute("media-type") ?? "" });
		if (path && hasToken(item.getAttribute("properties"), "nav")) navPath ??= path;
	}
	const spine = elementsNamed(opf, "spine")[0];
	if (!spine) throw new Error(NOT_PAGES);
	const progression = spine.getAttribute("page-progression-direction");
	const bookViewport = packageViewport(opf);

	const itemrefs = elementsNamed(spine, "itemref");
	if (itemrefs.length > ZIP_LIMITS.entries) throw new ImportLimitError("IMPORT_TOO_LARGE");
	const pageOf = new Map<string, ZipEntry | FixedLayoutPageSize | typeof UNSIZED>();
	const pages: ZipEntry[] = [];
	const textPages = new Map<number, FixedLayoutPageSize>();
	const unsized = new Set<number>();
	const spreadHints: (PageSpreadHint | null)[] = [];
	const firstPageOf = new Map<string, number>();
	for (const itemref of itemrefs) {
		if (itemref.getAttribute("linear") === "no") continue;
		deadline?.check();
		const item = manifest.get(itemref.getAttribute("idref") ?? "");
		if (!item) throw new Error(NOT_PAGES);
		let page = pageOf.get(item.path);
		if (page === undefined) {
			page = item.mediaType.startsWith("image/")
				? imageEntry(item.path)
				: pageOfDocument(await readPageDocument(item.path), item.path);
			pageOf.set(item.path, page);
		}
		if (!firstPageOf.has(item.path)) firstPageOf.set(item.path, pages.length);
		if (page !== UNSIZED && "name" in page) pages.push(page);
		else {
			const entry = byName.get(item.path);
			if (!entry) throw new Error(NOT_PAGES);
			if (page === UNSIZED) unsized.add(pages.length);
			else textPages.set(pages.length, page);
			pages.push(entry);
		}
		spreadHints.push(spreadHintOf(itemref.getAttribute("properties")));
	}
	if (pages.length === 0) throw new Error(NOT_PAGES);
	// Another text page's size, so the spread around a page that says it failed keeps its shape.
	const standIn = textPages.values().next().value ?? UNSIZED_STAND_IN;
	for (const index of unsized) textPages.set(index, standIn);

	function imageEntry(path: string | null): ZipEntry {
		const image = path ? byName.get(path) : undefined;
		if (!image || !isPageEntry(image.name)) throw new Error(NOT_PAGES);
		return image;
	}
	function pageOfDocument(
		doc: Document | null,
		docPath: string,
	): ZipEntry | FixedLayoutPageSize | typeof UNSIZED {
		if (!doc) throw new Error(NOT_PAGES);
		const sole = soleImageOf(doc, docPath);
		if (sole !== undefined) return imageEntry(sole);
		return viewportOf(doc) ?? bookViewport ?? UNSIZED;
	}

	const ncxPath = manifest.get(spine.getAttribute("toc") ?? "")?.path ?? null;
	const outline = await readOutline(navPath, ncxPath).catch(() => []);

	async function readOutline(nav: string | null, ncx: string | null) {
		const links = nav ? navLinks(await readPageDocument(nav), nav) : [];
		if (links.length === 0 && ncx) links.push(...ncxLinks(await readXml(ncx), ncx));
		const entries: FixedLayoutOutlineEntry[] = [];
		for (const { title, path } of links) {
			const page = path === null ? undefined : firstPageOf.get(path);
			if (page === undefined || !title) continue;
			entries.push({ title, page });
			if (entries.length >= OUTLINE_MAX_ENTRIES) break;
		}
		// The current entry is the last one at or before the place, which needs page order.
		return entries.sort((a, b) => a.page - b.page);
	}

	let inflated = 0;
	for (const page of new Set(pages)) {
		const issue = entryIssue(page);
		if (issue === "IMPORT_TOO_LARGE") throw new ImportLimitError(issue);
		if (issue) throw new Error(issue);
		inflated += page.size;
	}
	if (inflated > COMIC_MAX_INFLATED_BYTES) throw new ImportLimitError("IMPORT_TOO_LARGE");

	const pageAt = (index: number) => {
		const page = pages[index];
		if (!page) throw new RangeError(`No page ${index}`);
		return page;
	};
	return {
		pages,
		info: null,
		coverIndex: null,
		doublePages: new Set(),
		direction: progression === "rtl" || progression === "ltr" ? progression : null,
		metadata: {
			title: firstText(opf, "title"),
			creator: firstText(opf, "creator"),
			language: firstText(opf, "language"),
		},
		spreadHints,
		readPage: (index) => readZipEntry(source, pageAt(index)),
		readPageHead: (index, length) => readZipEntryHead(source, pageAt(index), length),
		textPages,
		outline,
		pageHtml: async (index) => {
			const size = textPages.get(index);
			if (!size) throw new RangeError(`No text page ${index}`);
			if (unsized.has(index)) throw new Error(NOT_PAGES);
			const entry = pageAt(index);
			if (entry.size > FXL_XML_MAX_BYTES) throw new ImportLimitError("IMPORT_TOO_LARGE");
			const doc = parsePageDocument(new TextDecoder().decode(await readZipEntry(source, entry)));
			if (!doc) throw new Error(NOT_PAGES);
			return sanitizedPageHtml(doc, entry.name, size, readResource, resolvePath);
		},
	};

	async function readResource(path: string): Promise<Uint8Array | null> {
		const entry = byName.get(path);
		if (!entry) return null;
		const issue = entryIssue(entry);
		if (issue === "IMPORT_TOO_LARGE") throw new ImportLimitError(issue);
		if (issue) return null;
		return readZipEntry(source, entry);
	}
}

type OutlineLink = { title: string; path: string | null };

/** The links of the nav's `toc` nav, else of its first nav. */
function navLinks(doc: Document | null, navPath: string): OutlineLink[] {
	if (!doc) return [];
	const navs = elementsNamed(doc, "nav");
	const toc =
		navs.find((nav) =>
			hasToken(nav.getAttribute("epub:type") ?? nav.getAttributeNS(OPS, "type"), "toc"),
		) ?? navs[0];
	if (!toc) return [];
	return elementsNamed(toc, "a").map((link) => ({
		title: outlineTitle(link.textContent),
		path: resolvePath(navPath, link.getAttribute("href")),
	}));
}

function ncxLinks(doc: Document | null, ncxPath: string): OutlineLink[] {
	if (!doc) return [];
	return elementsNamed(doc, "navPoint").map((point) => {
		const label = elementsNamed(point, "navLabel")[0];
		const content = Array.from(point.children).find((child) => child.localName === "content");
		return {
			title: outlineTitle(label ? elementsNamed(label, "text")[0]?.textContent : null),
			path: resolvePath(ncxPath, content?.getAttribute("src")),
		};
	});
}

const outlineTitle = (text: string | null | undefined) =>
	(text ?? "").replace(/\s+/g, " ").trim().slice(0, OUTLINE_TITLE_MAX_CHARS);

const hasToken = (list: string | null, token: string) => (list ?? "").split(/\s+/).includes(token);

const OPS = "http://www.idpf.org/2007/ops";

/** The package-wide `rendition:viewport`, which an older book names instead of each page. */
function packageViewport(opf: Document): FixedLayoutPageSize | null {
	const metadata = elementsNamed(opf, "metadata")[0];
	const meta = metadata
		? elementsNamed(metadata, "meta").find(
				(element) => element.getAttribute("property") === "rendition:viewport",
			)
		: undefined;
	return meta ? parseViewport(meta.textContent ?? "") : null;
}

const QUOTED = `(?:"[^"]*"|'[^']*')`;
const KNOWN_DOCTYPE = new RegExp(
	`^\\uFEFF?(<\\?xml[^>]*\\?>)?\\s*<!DOCTYPE\\s+(?:html|ncx)(?:\\s+(?:PUBLIC\\s+${QUOTED}(?:\\s+${QUOTED})?|SYSTEM\\s+${QUOTED}))?\\s*>`,
	"i",
);

/**
 * Parses XML from the file, or null. Entity declarations and an internal DTD
 * subset are how XML is made to expand or reach outside itself, so a document
 * with either is not parsed; an html or ncx DOCTYPE that only names an
 * external DTD (EPUB 2 pages and NCX files carry one) is dropped first.
 */
export function parseUntrusted(
	text: string,
	type: DOMParserSupportedType,
	parser: DomParserLike,
): Document | null {
	const xml = text.replace(KNOWN_DOCTYPE, "$1");
	if (/<!(?:DOCTYPE|ENTITY)/i.test(xml)) return null;
	try {
		const doc = parser.parseFromString(xml, type);
		return doc.getElementsByTagName("parsererror").length ? null : doc;
	} catch {
		return null;
	}
}

/**
 * For a page document that shows one picture and nothing else, that picture's
 * archive path (null when it leaves the archive); undefined for any other page.
 */
function soleImageOf(doc: Document, docPath: string): string | null | undefined {
	const body = elementsNamed(doc, "body")[0];
	if (!body || body.textContent?.trim() || body.querySelector(LIVE_CONTENT)) return undefined;
	const sources = [
		...elementsNamed(body, "img").map((img) => img.getAttribute("src")),
		...elementsNamed(body, "image").map(
			(image) => image.getAttributeNS(XLINK, "href") ?? image.getAttribute("href"),
		),
	];
	return sources.length === 1 ? resolvePath(docPath, sources[0]) : undefined;
}

function spreadHintOf(properties: string | null): PageSpreadHint | null {
	const hint = properties?.match(/(?:^|\s)(?:rendition:)?page-spread-(left|right|center)(?=\s|$)/);
	return (hint?.[1] as PageSpreadHint | undefined) ?? null;
}

function firstText(opf: Document, name: string): string | null {
	const metadata = elementsNamed(opf, "metadata")[0];
	const text = metadata ? elementsNamed(metadata, name)[0]?.textContent?.trim() : undefined;
	return text ? text.slice(0, METADATA_MAX_CHARS) : null;
}

/** By local name, so a prefixed `opf:item` counts and no parser's namespace wildcard is relied on. */
const elementsNamed = (root: ParentNode, name: string): Element[] =>
	Array.from(root.querySelectorAll("*")).filter((element) => element.localName === name);

const isInside = (path: string) =>
	!path.startsWith("/") &&
	!/^[a-z][a-z0-9+.-]*:/i.test(path) &&
	path.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");

/** `href` resolved against `from`'s folder, or null when it leaves the archive or is not a plain path. */
export function resolvePath(from: string, href: string | null | undefined): string | null {
	if (!href || /^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith("/")) return null;
	let decoded: string;
	try {
		decoded = decodeURIComponent(href.split(/[?#]/)[0]);
	} catch {
		return null;
	}
	const segments = from.split("/").slice(0, -1);
	for (const segment of decoded.split("/")) {
		if (segment === "" || segment === ".") continue;
		if (segment === "..") {
			if (segments.length === 0) return null;
			segments.pop();
		} else segments.push(segment);
	}
	const path = segments.join("/");
	return path && isInside(path) ? path : null;
}
