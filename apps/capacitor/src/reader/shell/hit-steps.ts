import { type Dispatch, type SetStateAction, useCallback, useEffect } from "react";
import type { PositionController } from "../position/types";
import type { SearchHits } from "./search-hits";

export type HitsController = Pick<PositionController, "onBrowse">;

/** The hits with the one current that ends after `word`, else the last: where Back to the saved place lands. */
export function hitAtWord(hits: SearchHits, word: number): SearchHits {
	const after = hits.spans.findIndex((span) => span.end > word);
	if (after < 0) return { ...hits, index: hits.spans.length - 1, isAhead: false };
	return { ...hits, index: after, isAhead: hits.spans[after].start > word };
}

/** The next or previous hit, wrapping at the ends. */
export function stepHit(hits: SearchHits, by: 1 | -1): SearchHits {
	if (by === 1 && hits.isAhead) return { ...hits, isAhead: false };
	const count = hits.spans.length;
	return { ...hits, index: (hits.index + by + count) % count, isAhead: false };
}

/**
 * Steps through the hits. Back to the saved place after a hit's jump makes the hit at that place
 * current, so the counter names it and a step goes on from there (LESE-414.3).
 */
export function useHitSteps(
	controller: HitsController | null | undefined,
	hits: SearchHits | null,
	show: (next: SearchHits) => void,
	setHits: Dispatch<SetStateAction<SearchHits | null>>,
) {
	useEffect(
		() =>
			controller?.onBrowse((event) => {
				if (event.kind === "leave" && event.how === "back")
					setHits((shown) => shown && hitAtWord(shown, event.anchor));
			}),
		[controller, setHits],
	);
	return useCallback((by: 1 | -1) => hits && show(stepHit(hits, by)), [hits, show]);
}
