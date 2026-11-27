import type { PdfByteSource } from "../pdf/range";
import type { DomParserLike } from "../types";
import { ImportLimitError } from "../utils/import-limits";
import { COMIC_MAX_INFLATED_BYTES, type ComicArchive, isPageEntry } from "./archive";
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

/** A fixed-layout EPUB read as its page images. */
export type FixedLayoutArchive = ComicArchive & {
	/** The spine's `page-progression-direction`, when it names one. */
	readonly direction: "ltr" | "rtl" | null;
	readonly spreadHints: readonly (PageSpreadHint | null)[];
	/** The package's first `dc:title`, `dc:creator` and `dc:language`, trimmed; null when absent. */
	readonly metadata: { title: string | null; creator: string | null; language: string | null };
};

const METADATA_MAX_CHARS = 500;

/** The container, the package and each page document are read whole; past this they are refused. */
export const FXL_XML_MAX_BYTES = 1024 * 1024;
/** All XML read for one book, together: page documents are a few hundred bytes each. */
export const FXL_XML_TOTAL_BYTES = 64 * 1024 * 1024;

const NOT_PAGES = "EPUB_FIXED_LAYOUT";
const XLINK = "http://www.w3.org/1999/xlink";
/** Elements that put something besides a picture on the page. */
const LIVE_CONTENT = "video,audio,canvas,iframe,object,embed,math,svg text,input,textarea,select";

/**
 * Opens a fixed-layout EPUB whose every spine page is one picture: the pages in
 * spine order, each the image its page document shows. All XML is untrusted: a
 * document declaring entities or an internal DTD subset is refused unparsed.
 * Throws `EPUB_FIXED_LAYOUT` for a book with any page that is not just a picture
 * (text pages are read as text one day, never half as pictures), and the zip
 * reader's own errors for a damaged or oversized file. `deadline` is checked
 * before each page, so an import can give up on a book that takes too long.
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
	const readPageDocument = async (name: string) => {
		const text = await readText(name);
		return (
			parseUntrusted(text, "application/xhtml+xml", parser) ??
			parseUntrusted(text, "text/html", parser)
		);
	};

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
	for (const item of elementsNamed(opf, "item")) {
		const id = item.getAttribute("id");
		const path = resolvePath(opfPath, item.getAttribute("href"));
		if (id && path) manifest.set(id, { path, mediaType: item.getAttribute("media-type") ?? "" });
	}
	const spine = elementsNamed(opf, "spine")[0];
	if (!spine) throw new Error(NOT_PAGES);
	const progression = spine.getAttribute("page-progression-direction");

	const itemrefs = elementsNamed(spine, "itemref");
	if (itemrefs.length > ZIP_LIMITS.entries) throw new ImportLimitError("IMPORT_TOO_LARGE");
	const imageOf = new Map<string, string | null>();
	const pages: ZipEntry[] = [];
	const spreadHints: (PageSpreadHint | null)[] = [];
	for (const itemref of itemrefs) {
		if (itemref.getAttribute("linear") === "no") continue;
		deadline?.check();
		const item = manifest.get(itemref.getAttribute("idref") ?? "");
		if (!item) throw new Error(NOT_PAGES);
		if (!item.mediaType.startsWith("image/") && !imageOf.has(item.path))
			imageOf.set(item.path, soleImageOf(await readPageDocument(item.path), item.path));
		const imagePath = item.mediaType.startsWith("image/") ? item.path : imageOf.get(item.path);
		const image = imagePath ? byName.get(imagePath) : undefined;
		if (!image || !isPageEntry(image.name)) throw new Error(NOT_PAGES);
		pages.push(image);
		spreadHints.push(spreadHintOf(itemref.getAttribute("properties")));
	}
	if (pages.length === 0) throw new Error(NOT_PAGES);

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
	};
}

/**
 * Parses XML from the file, or null. Entity declarations and an internal DTD
 * subset are how XML is made to expand or reach outside itself, so a document
 * with either is not parsed; an html DOCTYPE without a subset is dropped first.
 */
export function parseUntrusted(
	text: string,
	type: DOMParserSupportedType,
	parser: DomParserLike,
): Document | null {
	const xml = text.replace(/^\uFEFF?(<\?xml[^>]*\?>)?\s*<!DOCTYPE\s+html\b[^[>]*>/i, "$1");
	if (/<!(?:DOCTYPE|ENTITY)/i.test(xml)) return null;
	try {
		const doc = parser.parseFromString(xml, type);
		return doc.getElementsByTagName("parsererror").length ? null : doc;
	} catch {
		return null;
	}
}

/** The archive path of the one picture a page document shows, or null when it shows anything else. */
function soleImageOf(doc: Document | null, docPath: string): string | null {
	const body = doc ? elementsNamed(doc, "body")[0] : undefined;
	if (!body || body.textContent?.trim() || body.querySelector(LIVE_CONTENT)) return null;
	const sources = [
		...elementsNamed(body, "img").map((img) => img.getAttribute("src")),
		...elementsNamed(body, "image").map(
			(image) => image.getAttributeNS(XLINK, "href") ?? image.getAttribute("href"),
		),
	];
	return sources.length === 1 ? resolvePath(docPath, sources[0]) : null;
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
