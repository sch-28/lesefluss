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
			return !!next;
		},
		[goToWord],
	);
	const start = useCallback(
		(charOffset: number, query: string) =>
			!!searchable && show(searchHits(searchable.text, searchable.wordChars, query, charOffset)),
		[searchable, show],
	);
	/** A library text hit opened here: its words marked from `word` on; false when none are here. */
	const startAtWord = (word: number, query: string) =>
		start(searchable?.wordChars[word] ?? 0, query);
	const step = useHitSteps(controller, hits, show, setHits);
	const close = useCallback(() => setHits(null), []);
	/** A highlight or note hit: an earlier text hit's bar would step away from it. */
	const jumpToWord = useCallback(
		(word: number) => {
			setHits(null);
			goToWord(word);
		},
		[goToWord],
	);
	const marks = hits?.marks;
	useEffect(() => decorations?.set("search", marks ?? []), [decorations, marks]);
	return { hits, start, startAtWord, step, close, jumpToWord };
}

export type SearchHitNav = ReturnType<typeof useSearchHits>;
