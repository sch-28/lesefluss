import { BOOK_STEP_LIMIT, findInText } from "@/services/search/find-in-text";
import type { WordSpan } from "../layouts/layout";
import { wordAtOrAfterChar } from "../model/book-model";

/**
 * The search modal's hits as word spans, one per hit, and the one on screen;
 * `marks` are the matched words themselves, which a hit of several words spread apart holds.
 */
export type SearchHits = {
	spans: WordSpan[];
	marks: WordSpan[];
	index: number;
	/** Set while the search stopped at its limit: the same hits and every later one, the same hit current. */
	all?: () => SearchHits;
	/** The current hit lies past the place on screen, so the next step shows it rather than the one after. */
	isAhead?: boolean;
};

/** The word whose text holds `char`. */
export const wordHolding = (wordChars: Int32Array, char: number) =>
	Math.max(0, wordAtOrAfterChar(wordChars, char + 1) - 1);

const spanOf = (wordChars: Int32Array, start: number, end: number): WordSpan => ({
	start: wordHolding(wordChars, start),
	end: wordHolding(wordChars, end - 1) + 1,
});

/**
 * The hits the search modal lists for `query`, current the one starting at `atChar`,
 * else the first that ends after it, else the last; null without hits.
 */
export function searchHits(
	text: string,
	wordChars: Int32Array,
	query: string,
	atChar: number,
	limit = BOOK_STEP_LIMIT,
): SearchHits | null {
	const found = findInText(text, query, limit);
	if (!found.length) return null;
	const isCapped = found.length === limit;
	if (isCapped && found[limit - 1].end <= atChar)
		return searchHits(text, wordChars, query, atChar, Number.POSITIVE_INFINITY);
	const exact = found.findIndex((hit) => hit.start === atChar);
	const after = found.findIndex((hit) => hit.end > atChar);
	const hits: SearchHits = {
		spans: found.map((hit) => spanOf(wordChars, hit.start, hit.end)),
		marks: found.flatMap((hit) => hit.matches.map(([s, e]) => spanOf(wordChars, s, e))),
		index: exact >= 0 ? exact : after >= 0 ? after : found.length - 1,
	};
	if (!isCapped) return hits;
	const everything = () =>
		searchHits(text, wordChars, query, atChar, Number.POSITIVE_INFINITY) ?? hits;
	return { ...hits, all: everything };
}
