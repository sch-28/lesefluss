import { BOOK_HIT_LIMIT, findInText } from "@/services/search/find-in-text";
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
	isCapped: boolean;
	/** The current hit lies past the place on screen, so the next step shows it rather than the one after. */
	isAhead?: boolean;
	/** The place lies past the last loaded hit of a capped list: no hit is current. */
	isPast?: boolean;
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
): SearchHits | null {
	const found = findInText(text, query);
	if (!found.length) return null;
	const exact = found.findIndex((hit) => hit.start === atChar);
	const after = found.findIndex((hit) => hit.end > atChar);
	return {
		spans: found.map((hit) => spanOf(wordChars, hit.start, hit.end)),
		marks: found.flatMap((hit) => hit.matches.map(([s, e]) => spanOf(wordChars, s, e))),
		index: exact >= 0 ? exact : after >= 0 ? after : found.length - 1,
		isCapped: found.length === BOOK_HIT_LIMIT,
	};
}
