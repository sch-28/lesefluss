import { formatPercent } from "../../utils/format-percent";
import type { Highlight } from "../db/schema";
import type { SearchResult } from "./library-search";
import { excerpt, markMatches, normalizeQuery } from "./marked";

/** The share of the book before `word`, as the search rows show it. */
function bookPlace(word: number, wordCount: number): string {
	return formatPercent(wordCount > 0 ? (word / wordCount) * 100 : 0);
}

/** One book's highlights and notes whose text or note holds `raw`, in reading order. */
export function searchBookHighlights(
	highlights: readonly Highlight[],
	raw: string,
	wordCount: number,
): SearchResult[] {
	const query = normalizeQuery(raw);
	if (!query) return [];
	const holds = (value: string) => markMatches(value, query).matches.length > 0;
	return highlights
		.filter((h) => holds(h.text ?? "") || holds(h.note ?? ""))
		.sort((a, b) => a.startWord - b.startWord)
		.map((h) => {
			const text = h.text ?? "";
			const note = h.note ?? "";
			return {
				kind: "highlight",
				id: h.id,
				bookId: h.bookId,
				bookTitle: null,
				title: excerpt(text || note, query),
				sub: text && note ? excerpt(note, query) : null,
				detail: [text, note].filter(Boolean).join("\n\n"),
				word: h.startWord,
				place: bookPlace(h.startWord, wordCount),
				date: h.updatedAt,
			};
		});
}
