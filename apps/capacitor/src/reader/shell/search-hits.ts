import { buildResults, MAX_RESULTS } from "@/pages/reader/search-modal";
import type { WordSpan } from "../layouts/layout";
import { wordAtOrAfterChar } from "../model/book-model";

/** The search modal's matches as word spans, and the one on screen. */
export type SearchHits = { spans: WordSpan[]; index: number; isCapped: boolean };

/** The word whose text holds `char`. */
export const wordHolding = (wordChars: Int32Array, char: number) =>
	Math.max(0, wordAtOrAfterChar(wordChars, char + 1) - 1);

/** The matches of `query` the search modal lists, with the one at `atChar` current; null without matches. */
export function searchHits(
	text: string,
	wordChars: Int32Array,
	query: string,
	atChar: number,
): SearchHits | null {
	const offsets = buildResults(text, query).map((r) => r.offset);
	if (!offsets.length) return null;
	const spans = offsets.map((offset) => ({
		start: wordHolding(wordChars, offset),
		end: wordHolding(wordChars, offset + query.length - 1) + 1,
	}));
	return {
		spans,
		index: Math.max(0, offsets.indexOf(atChar)),
		isCapped: offsets.length === MAX_RESULTS,
	};
}

/** The next or previous hit, wrapping at the ends. */
export function stepHit(hits: SearchHits, by: 1 | -1): SearchHits {
	const count = hits.spans.length;
	return { ...hits, index: (hits.index + by + count) % count };
}
