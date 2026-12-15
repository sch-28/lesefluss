import { useCallback, useEffect, useState } from "react";
import type { Decorations } from "../decorations/decorations";
import type { BookModel } from "../model/book-model";
import { type HitsController, useHitSteps } from "./hit-steps";
import { type SearchHits, searchHits } from "./search-hits";

/**
 * The search modal's matches, marked in the book and stepped through. Each step
 * is a jump preview: the saved position moves only once the user reads there.
 */
export function useSearchHits(
	goToWord: (word: number) => void,
	decorations: Decorations | null | undefined,
	searchable: Pick<BookModel, "text" | "wordChars"> | null | undefined,
	controller?: HitsController | null,
) {
	const [hits, setHits] = useState<SearchHits | null>(null);
	const show = useCallback(
		(next: SearchHits | null) => {
			setHits(next);
			if (next) goToWord(next.spans[next.index].start);
		},
		[goToWord],
	);
	const start = useCallback(
		(charOffset: number, query: string) =>
			searchable && show(searchHits(searchable.text, searchable.wordChars, query, charOffset)),
		[searchable, show],
	);
	/** A library text hit opened here: its words marked from `word` on; false when none are here. */
	const startAtWord = useCallback(
		(word: number, query: string) => {
			if (!searchable) return false;
			const at = searchable.wordChars[word] ?? 0;
			const found = searchHits(searchable.text, searchable.wordChars, query, at);
			show(found);
			return !!found;
		},
		[searchable, show],
	);
	const step = useHitSteps(controller, hits, show, setHits);
	const close = useCallback(() => setHits(null), []);

	const marks = hits?.marks;
	useEffect(() => decorations?.set("search", marks ?? []), [decorations, marks]);
	return { hits, start, startAtWord, step, close };
}

export type SearchHitNav = ReturnType<typeof useSearchHits>;
