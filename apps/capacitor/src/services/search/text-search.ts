import { sql } from "drizzle-orm";
import { db } from "../db";
import { LONG_TEXT_CHUNK, readLongText } from "../db/long-text";
import { longText } from "../db/queries/books";
import { bookContent } from "../db/schema";
import { ftsMatch, queryTokens } from "./fts-query";
import type { SearchGroup, SearchResult } from "./library-search";
import { PASSAGE_CHARS } from "./passages";
import { ftsTableExists, type PassageHit, searchPassages } from "./text-index-store";
import { markTokens, snippetAround } from "./text-marks";

/** Passages read per query; a count at the cap means at least that many. */
export const TEXT_LIMIT = 300;
/** Passages per book in the All view: one, so a book is listed once there; Show all lists them all. */
export const OVERVIEW_PER_BOOK = 1;

const ASTRAL = "*[\u{10000}-\u{10FFFF}]*";

const MAX_ASTRAL_KNOWN = 1000;
const astralKnown = new Map<string, boolean>();

/** Whether a book's text holds a character past the BMP; scanned once per indexed text, not per query. */
async function hasAstral(bookId: string, indexedAs: string): Promise<boolean> {
	const key = `${bookId}:${indexedAs}`;
	const known = astralKnown.get(key);
	if (known !== undefined) return known;
	const [row] = await db.values<[number]>(
		sql`SELECT (content GLOB ${ASTRAL}) AS astral FROM book_content WHERE book_id = ${bookId}`,
	);
	const astral = Number(row?.[0] ?? 0) === 1;
	if (astralKnown.size >= MAX_ASTRAL_KNOWN) astralKnown.clear();
	astralKnown.set(key, astral);
	return astral;
}

/**
 * The text of each passage of one book. SQLite's `substr` counts code points
 * and a passage's offsets are UTF-16, so the two agree only in a book without
 * characters past the BMP; a book with any (emoji) is read whole, the rest in
 * the long-text chunks the passages fall in.
 */
async function passageTexts(bookId: string, passages: readonly PassageHit[]): Promise<string[]> {
	if (await hasAstral(bookId, passages[0]?.indexedAs ?? "")) {
		const text =
			(await readLongText(
				longText,
				bookContent,
				bookContent.content,
				bookContent.bookId,
				bookId,
			)) ?? "";
		return passages.map((p) => text.slice(p.start, p.start + p.length));
	}
	const windows = new Map<number, string>();
	const out: string[] = [];
	for (const p of passages) {
		const chunk = Math.floor(p.start / LONG_TEXT_CHUNK);
		let window = windows.get(chunk);
		if (window === undefined) {
			// The overlap holds a passage that starts in this chunk and ends in the next.
			const [read] = await db.values<[string | null]>(
				sql`SELECT substr(content, ${chunk * LONG_TEXT_CHUNK + 1}, ${LONG_TEXT_CHUNK + 2 * PASSAGE_CHARS}) AS window FROM book_content WHERE book_id = ${bookId}`,
			);
			window = read?.[0] ?? "";
			windows.set(chunk, window);
		}
		const from = p.start - chunk * LONG_TEXT_CHUNK;
		out.push(window.slice(from, from + p.length));
	}
	return out;
}

function textResult(hit: PassageHit, passage: string, tokens: readonly string[]): SearchResult {
	const marked = markTokens(passage, tokens);
	return {
		kind: "text",
		id: `${hit.bookId}:${hit.start}`,
		bookId: hit.bookId,
		bookTitle: hit.bookTitle,
		title: snippetAround(marked),
		sub: null,
		detail: passage,
		word: null,
		char: hit.start + (marked.matches[0]?.[0] ?? 0),
		passage: marked,
		date: null,
	};
}

/**
 * One example hit per book, books in the rank order of their best hit: the first hit at or after
 * the reader's place (`readerChar`), else the book's first hit; it counts the book's other hits.
 */
export function overviewOf(
	items: readonly SearchResult[],
	readerChar: (bookId: string | null) => number = () => 0,
): SearchResult[] {
	const byBook = new Map<string | null, SearchResult[]>();
	for (const item of items) byBook.set(item.bookId, [...(byBook.get(item.bookId) ?? []), item]);
	const out: SearchResult[] = [];
	for (const [bookId, hits] of byBook) {
		const place = readerChar(bookId);
		const inText = [...hits].sort((a, b) => (a.char ?? 0) - (b.char ?? 0));
		const from = inText.findIndex((hit) => (hit.char ?? 0) >= place);
		const shown = inText.slice(Math.max(0, from), Math.max(0, from) + OVERVIEW_PER_BOOK);
		const rest = hits.length - shown.length;
		out.push(...shown.map((item, n) => (n === 0 && rest > 0 ? { ...item, more: rest } : item)));
	}
	return out;
}

/** Books in the rank order of their best hit, each book's hits in text order (D8). */
export function inBookOrder(items: readonly SearchResult[]): SearchResult[] {
	const byBook = new Map<string | null, SearchResult[]>();
	for (const item of items) byBook.set(item.bookId, [...(byBook.get(item.bookId) ?? []), item]);
	return [...byBook.values()].flatMap((hits) => hits.sort((a, b) => (a.char ?? 0) - (b.char ?? 0)));
}

/**
 * Passages of book text that hold every word of `raw`, books best first and each book's in
 * text order, as the Text group; null without a word to search or an index to search in. The
 * query reaches MATCH only through `ftsMatch`. Throws when the search fails.
 */
export async function searchText(raw: string, signal?: AbortSignal): Promise<SearchGroup | null> {
	const match = ftsMatch(raw);
	if (match === null || !(await ftsTableExists())) return null;
	const hits = await searchPassages(match, TEXT_LIMIT);
	signal?.throwIfAborted();
	if (hits.length === 0) return null;
	const byBook = new Map<string, PassageHit[]>();
	for (const hit of hits) byBook.set(hit.bookId, [...(byBook.get(hit.bookId) ?? []), hit]);
	const texts = new Map<PassageHit, string>();
	for (const [bookId, passages] of byBook) {
		const read = await passageTexts(bookId, passages);
		for (const [i, p] of passages.entries()) texts.set(p, read[i] ?? "");
		signal?.throwIfAborted();
	}
	const readerChars = new Map(hits.map((hit) => [hit.bookId as string | null, hit.readerChar]));
	const tokens = queryTokens(raw);
	const items = inBookOrder(hits.map((hit) => textResult(hit, texts.get(hit) ?? "", tokens)));
	return {
		kind: "text",
		count: items.length,
		isCapped: hits.length === TEXT_LIMIT,
		items,
		overview: overviewOf(items, (bookId) => readerChars.get(bookId) ?? 0),
	};
}
