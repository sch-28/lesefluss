import {
	BOOK_DESCRIPTION_MAX,
	BOOK_SERIES_INDEX_MAX,
	BOOK_SERIES_VOLUME_MAX,
} from "@lesefluss/core";
import type { DomParserLike } from "../types";
import { plainText } from "../utils/plain-text";

/** What a comic's ComicInfo.xml says about it; every field is a hint from an untrusted file. */
export type ComicInfo = {
	title: string | null;
	series: string | null;
	number: number | null;
	/** `Volume`: which run of the series, often its start year. */
	volume: string | null;
	writer: string | null;
	/** `Summary` as plain text, capped as a description syncs. */
	summary: string | null;
	/** The file's own page count, never trusted over the archive's. */
	pageCount: number | null;
	/** `Manga` set to right-to-left; a hint only, the reader's own choice wins. */
	isRightToLeft: boolean;
	/** The page marked `FrontCover`, counted from 0 as the file counts it. */
	coverIndex: number | null;
	/** Pages marked `Deleted`, counted the same way. */
	deletedIndexes: ReadonlySet<number>;
	/** Pages marked `DoublePage`: a two-page spread in one image. */
	doublePageIndexes: ReadonlySet<number>;
};

export const COMIC_INFO_MAX_BYTES = 1024 * 1024;
const FIELD_MAX = 500;

const text = (root: Element, tag: string, max = FIELD_MAX): string | null => {
	for (const child of Array.from(root.children)) {
		if (child.localName !== tag) continue;
		const value = child.textContent?.trim().slice(0, max);
		return value || null;
	}
	return null;
};

const count = (value: string | null | undefined): number | null => {
	if (!value || !/^\d{1,6}$/.test(value.trim())) return null;
	return Number(value.trim());
};

/**
 * Parse ComicInfo.xml. A document with a DOCTYPE or entity declaration is not
 * parsed at all: nothing a comic needs is there, and it is how XML is made to
 * expand or reach outside itself. Null for anything that is not a ComicInfo.
 */
export function parseComicInfo(bytes: Uint8Array, domParser: DomParserLike): ComicInfo | null {
	const xml = new TextDecoder().decode(bytes);
	if (/<!(?:DOCTYPE|ENTITY)/i.test(xml)) return null;
	let doc: Document;
	try {
		doc = domParser.parseFromString(xml, "application/xml");
	} catch {
		return null;
	}
	const root = doc.documentElement;
	if (!root || root.localName !== "ComicInfo" || doc.getElementsByTagName("parsererror").length)
		return null;
	const number = text(root, "Number");
	const parsedNumber =
		number && /^\d{1,6}(?:\.\d{1,3})?$/.test(number) && Number(number) <= BOOK_SERIES_INDEX_MAX
			? Number(number)
			: null;
	let coverIndex: number | null = null;
	const deletedIndexes = new Set<number>();
	const doublePageIndexes = new Set<number>();
	for (const page of Array.from(root.getElementsByTagName("Page"))) {
		// ComicRack writes its page-type flags as a space-separated list.
		const types = (page.getAttribute("Type") ?? "").split(/\s+/);
		const image = count(page.getAttribute("Image"));
		if (image === null) continue;
		if (page.getAttribute("DoublePage")?.trim().toLowerCase() === "true")
			doublePageIndexes.add(image);
		if (types.includes("Deleted")) deletedIndexes.add(image);
		else if (types.includes("FrontCover")) coverIndex ??= image;
	}
	return {
		title: text(root, "Title"),
		series: text(root, "Series"),
		number: parsedNumber,
		volume: text(root, "Volume")?.slice(0, BOOK_SERIES_VOLUME_MAX).trim() || null,
		writer: text(root, "Writer"),
		summary: plainText(text(root, "Summary", COMIC_INFO_MAX_BYTES) ?? "", BOOK_DESCRIPTION_MAX),
		pageCount: count(text(root, "PageCount")),
		isRightToLeft: text(root, "Manga") === "YesAndRightToLeft",
		coverIndex,
		deletedIndexes,
		doublePageIndexes,
	};
}
