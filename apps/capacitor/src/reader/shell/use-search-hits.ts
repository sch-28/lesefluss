import { useCallback, useEffect, useState } from "react";
import type { Decorations } from "../decorations/decorations";
import type { BookModel } from "../model/book-model";
import { type SearchHits, searchHits, stepHit } from "./search-hits";

/**
 * The search modal's matches, marked in the book and stepped through. Each step
 * is a jump preview: the saved position moves only once the user reads there.
 */
export function useSearchHits(
	goToWord: (word: number) => void,
	decorations: Decorations | null,
	searchable: Pick<BookModel, "text" | "wordChars"> | null | undefined,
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
	const step = useCallback((by: 1 | -1) => hits && show(stepHit(hits, by)), [hits, show]);
	const close = useCallback(() => setHits(null), []);

	const spans = hits?.spans;
	useEffect(() => decorations?.set("search", spans ?? []), [decorations, spans]);
	return { hits, start, step, close };
}

export type SearchHitNav = ReturnType<typeof useSearchHits>;
