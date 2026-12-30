import { type WordIndex, wordPos } from "@lesefluss/core";
import type { PageMap } from "@/services/page-maps/build";
import type { BookSlice } from "./page-words";

/** A page past the map's last link is matched against this many of the book's words at most. */
const LAST_PAGE_WORDS = 4000;

/** The book's own words, there once the text has loaded: what a page's words are linked to. */
export type BookText = { index: WordIndex; map: PageMap };

/** The book's words `start` to `end` (inclusive) joined, as a highlight of them saves its text. */
export const bookTextOf = (index: WordIndex, start: number, end: number) =>
	wordsBetween(index, start, Math.min(end + 1, index.wordCount)).join(" ");

/** The book's words from the page's linked start to the next linked page's; null on an unlinked page. */
export function sliceOf({ index, map }: BookText, page: number): BookSlice | null {
	const start = map.starts[page];
	if (start === null || start === undefined) return null;
	let end = Math.min(index.wordCount, start + LAST_PAGE_WORDS);
	for (let next = page + 1; next < map.starts.length; next++) {
		const at = map.starts[next];
		if (at === null || at === undefined) continue;
		end = Math.min(end, at);
		break;
	}
	return { start, words: wordsBetween(index, start, end) };
}

const wordsBetween = (index: WordIndex, start: number, end: number) =>
	Array.from({ length: Math.max(0, end - start) }, (_, i) => index.wordAt(wordPos(start + i)).word);
