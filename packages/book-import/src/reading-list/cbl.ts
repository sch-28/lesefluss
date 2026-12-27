import {
	BOOK_SERIES_INDEX_MAX,
	BOOK_SERIES_NAME_MAX,
	BOOK_SERIES_VOLUME_MAX,
	COLLECTION_ENTRY_TITLE_MAX,
	COLLECTION_NAME_MAX,
} from "@lesefluss/core";
import type { DomParserLike } from "../types";
import { declaresDoctypeOrEntity, nestsTooDeepOrUnclosed } from "../utils/untrusted-xml";

/**
 * One issue of a reading list; `number` is null when the list's number is not a
 * plain one ("1.MU", "Annual"). `year` is the year a pasted line gave in
 * parentheses, often the cover year, which only helps pick between volumes.
 */
export type ReadingListEntry = {
	title: string;
	series: string;
	number: number | null;
	volume: string | null;
	year: number | null;
};

export type ReadingList = {
	name: string;
	entries: ReadingListEntry[];
};

export type ReadingListErrorCode =
	| "READING_LIST_BROKEN"
	| "READING_LIST_TOO_LARGE"
	| "READING_LIST_EMPTY";

export class ReadingListError extends Error {
	declare message: ReadingListErrorCode;
}

export const READING_LIST_MAX_BYTES = 4 * 1024 * 1024;
/** Well under `COLLECTION_ENTRIES_PUSH_MAX`, so one list fits a sync push. */
export const READING_LIST_MAX_ENTRIES = 2000;
const MAX_DEPTH = 16;

const SPACES = /\s+/g;
const PLAIN_NUMBER = /^\d{1,6}(?:\.\d{1,3})?$/;

const clean = (value: string | null | undefined, max: number): string =>
	(value ?? "").replace(SPACES, " ").trim().slice(0, max);

const childrenNamed = (parent: Element, name: string): Element[] =>
	Array.from(parent.children).filter((child) => child.localName === name);

function parseNumber(raw: string): number | null {
	if (!PLAIN_NUMBER.test(raw)) return null;
	const number = Number(raw);
	return number <= BOOK_SERIES_INDEX_MAX ? number : null;
}

function entryOf(book: Element): ReadingListEntry | null {
	const series = clean(book.getAttribute("Series"), BOOK_SERIES_NAME_MAX);
	if (!series) return null;
	const rawNumber = clean(book.getAttribute("Number"), 20);
	const volume = clean(book.getAttribute("Volume"), BOOK_SERIES_VOLUME_MAX);
	const name = volume ? `${series} (${volume})` : series;
	const title = (rawNumber ? `${name} #${rawNumber}` : name).slice(0, COLLECTION_ENTRY_TITLE_MAX);
	return { title, series, number: parseNumber(rawNumber), volume: volume || null, year: null };
}

/**
 * Parse a ComicRack reading list (.cbl): its name and its issues in order. The
 * file is untrusted: a document with a DOCTYPE or entity declaration is refused
 * unparsed, as are files past the size, depth or entry limits. A book without
 * a series name is skipped; a list with none left is empty.
 */
export function parseReadingList(
	bytes: Uint8Array,
	fileName: string,
	domParser: DomParserLike,
): ReadingList {
	if (bytes.byteLength > READING_LIST_MAX_BYTES)
		throw new ReadingListError("READING_LIST_TOO_LARGE");
	const xml = new TextDecoder().decode(bytes);
	if (declaresDoctypeOrEntity(xml) || nestsTooDeepOrUnclosed(xml, MAX_DEPTH))
		throw new ReadingListError("READING_LIST_BROKEN");
	let doc: Document;
	try {
		doc = domParser.parseFromString(xml, "application/xml");
	} catch {
		throw new ReadingListError("READING_LIST_BROKEN");
	}
	const root = doc.documentElement;
	if (!root || root.localName !== "ReadingList" || doc.getElementsByTagName("parsererror").length)
		throw new ReadingListError("READING_LIST_BROKEN");
	const books = childrenNamed(root, "Books").flatMap((list) => childrenNamed(list, "Book"));
	if (books.length > READING_LIST_MAX_ENTRIES) throw new ReadingListError("READING_LIST_TOO_LARGE");
	const entries = books.map(entryOf).filter((entry) => entry !== null);
	if (entries.length === 0) throw new ReadingListError("READING_LIST_EMPTY");
	const listName = childrenNamed(root, "Name")[0]?.textContent;
	const name =
		clean(listName, COLLECTION_NAME_MAX) ||
		clean(fileName.replace(/\.cbl$/i, ""), COLLECTION_NAME_MAX) ||
		"Reading order";
	return { name, entries };
}
