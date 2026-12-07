import type { PdfByteSource } from "../pdf/range";
import type { DomParserLike } from "../types";
import { ImportLimitError } from "../utils/import-limits";
import { COMIC_INFO_MAX_BYTES, type ComicInfo, parseComicInfo } from "./comic-info";
import { entryIssue, readZipDirectory, readZipEntry, readZipEntryHead, type ZipEntry } from "./zip";

/** What all of a comic's pages may inflate to, together, where the import keeps or holds the whole file. */
export const COMIC_MAX_INFLATED_BYTES = 4 * 1024 * 1024 * 1024;

const PAGE_EXTENSION = /\.(?:jpe?g|png|gif|webp)$/i;

/**
 * Whether an entry is a page: an image by name, at a plain relative path. An
 * absolute or `..` path, a hidden or `__MACOSX` entry and anything that is not
 * an image by name (a nested archive among them) are left out, never opened.
 * The name only picks the candidates; a page's bytes still have to be an image.
 */
export function isPageEntry(name: string): boolean {
	if (name.endsWith("/") || name.startsWith("/") || /^[a-z]:/i.test(name)) return false;
	const segments = name.split("/");
	if (segments.some((s) => s === "" || s === ".." || s.startsWith(".") || s === "__MACOSX"))
		return false;
	return PAGE_EXTENSION.test(name);
}

const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

/** Natural order, folder by folder: `2.jpg` before `10.jpg`, `ch2/` before `ch10/`; ties by code point, so every device agrees. */
export function comparePageNames(a: string, b: string): number {
	const left = a.split("/");
	const right = b.split("/");
	for (let i = 0; i < Math.min(left.length, right.length); i++) {
		const order = collator.compare(left[i], right[i]);
		if (order !== 0) return order;
	}
	if (left.length !== right.length) return left.length - right.length;
	return a < b ? -1 : a > b ? 1 : 0;
}

export type ComicArchive = {
	/** The pages in reading order, without those ComicInfo marks deleted. */
	readonly pages: readonly ZipEntry[];
	readonly info: ComicInfo | null;
	/** ComicInfo's front cover among `pages`, if it marks one that is kept. */
	readonly coverIndex: number | null;
	/** ComicInfo's double pages among `pages`. */
	readonly doublePages: ReadonlySet<number>;
	readPage(index: number): Promise<Uint8Array>;
	readPageHead(index: number, length: number): Promise<Uint8Array>;
};

/**
 * Open a CBZ: its pages, in natural order, and its ComicInfo.xml. The page
 * list is a book's page count, so it depends only on the file: the import and
 * every later open read ComicInfo the same way. Throws
 * `COMIC_DAMAGED`, `COMIC_UNSUPPORTED`, `COMIC_ENCRYPTED`, `COMIC_NO_PAGES` or
 * `IMPORT_TOO_LARGE`; a page whose directory record cannot be read is refused
 * here, a page whose bytes are not a picture only when it is drawn. A
 * `streamed` comic is read page by page from the user's storage and kept
 * nowhere, so only each page's own limits apply, not the pages' sum.
 */
export async function openComicArchive(
	source: PdfByteSource,
	domParser?: DomParserLike,
	{ streamed = false }: { streamed?: boolean } = {},
): Promise<ComicArchive> {
	const entries = await readZipDirectory(source);
	const images = entries
		.filter((entry) => isPageEntry(entry.name))
		.sort((a, b) => comparePageNames(a.name, b.name));
	if (images.length === 0) throw new Error("COMIC_NO_PAGES");
	const info = await readInfo(source, entries, domParser);
	const deleted = info?.deletedIndexes ?? new Set<number>();
	const kept = images.filter((_, index) => !deleted.has(index));
	// A ComicInfo that deletes every page is wrong about the file, not a comic without pages.
	const pages = kept.length > 0 ? kept : images;
	const cover = info?.coverIndex != null ? images[info.coverIndex] : undefined;
	const coverIndex = cover ? pages.indexOf(cover) : -1;
	let inflated = 0;
	for (const page of pages) {
		const issue = entryIssue(page);
		if (issue === "IMPORT_TOO_LARGE") throw new ImportLimitError(issue);
		if (issue) throw new Error(issue);
		inflated += page.size;
	}
	if (!streamed && inflated > COMIC_MAX_INFLATED_BYTES)
		throw new ImportLimitError("IMPORT_TOO_LARGE");
	const doublePages = new Set<number>();
	for (const index of info?.doublePageIndexes ?? []) {
		const page = images[index] ? pages.indexOf(images[index]) : -1;
		if (page >= 0) doublePages.add(page);
	}
	return {
		pages,
		info,
		coverIndex: coverIndex >= 0 ? coverIndex : null,
		doublePages,
		readPage: (index) => readZipEntry(source, pageAt(pages, index)),
		readPageHead: (index, length) => readZipEntryHead(source, pageAt(pages, index), length),
	};
}

function pageAt(pages: readonly ZipEntry[], index: number): ZipEntry {
	const page = pages[index];
	if (!page) throw new RangeError(`No page ${index}`);
	return page;
}

/**
 * ComicInfo is optional, but its deleted pages change the page count: only what the
 * file itself says (too large, not readable as an entry, malformed) leaves it out.
 * A failed read throws, so no device opens the book with another count.
 */
async function readInfo(
	source: PdfByteSource,
	entries: readonly ZipEntry[],
	domParser: DomParserLike | undefined,
): Promise<ComicInfo | null> {
	const entry = entries.find((e) => e.name.toLowerCase() === "comicinfo.xml");
	if (!entry || entry.size > COMIC_INFO_MAX_BYTES || entryIssue(entry)) return null;
	const parser = domParser ?? (typeof DOMParser === "function" ? new DOMParser() : null);
	if (!parser) throw new Error("ComicInfo needs a DOMParser");
	let bytes: Uint8Array;
	try {
		bytes = await readZipEntry(source, entry);
	} catch (err) {
		if (err instanceof Error && err.message === "COMIC_DAMAGED") return null;
		throw err;
	}
	try {
		return parseComicInfo(bytes, parser);
	} catch {
		return null;
	}
}

/** A byte source over bytes already in memory. */
export function bytesSource(bytes: ArrayBuffer): PdfByteSource {
	const view = new Uint8Array(bytes);
	return {
		size: view.byteLength,
		read: async (offset, length) => view.subarray(offset, offset + length),
	};
}
