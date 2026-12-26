import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Decorations } from "../decorations/decorations";
import { asHitJump } from "../layouts/jump-context";
import type { WordSpan } from "../layouts/layout";
import type { HitsController } from "./hit-steps";
import type { SearchHits } from "./search-hits";

/** The marks of the current hit, which the reader draws apart from the rest; none past a capped list. */
export function currentMarks(hits: SearchHits): WordSpan[] {
	if (hits.isPast) return [];
	const { start, end } = hits.spans[hits.index];
	return hits.marks.filter((mark) => mark.start >= start && mark.end <= end);
}

type HitJump = { word: number; isStep: boolean };

/**
 * Shows `next` and takes the view to its current hit once the hit bar is laid out: the bar takes
 * the view's bottom, and a hit aimed before it would land under it (LESE-416.1). A ▲/▼ step
 * (`isStep`) adds no Earlier/Later step.
 */
export function useShowHit(
	setHits: (next: SearchHits | null) => void,
	goToWord: (word: number) => void,
	controller: HitsController | null | undefined,
) {
	const [jump, setJump] = useState<HitJump | null>(null);
	const latest = useRef({ goToWord, controller });
	latest.current = { goToWord, controller };
	useLayoutEffect(() => {
		if (!jump) return;
		const { goToWord, controller } = latest.current;
		const go = () => asHitJump(() => goToWord(jump.word));
		if (jump.isStep && controller) controller.unrecorded(go);
		else go();
	}, [jump]);
	return useCallback(
		(next: SearchHits | null, isStep = false) => {
			setHits(next);
			setJump(next && { word: next.spans[next.index].start, isStep });
			return !!next;
		},
		[setHits],
	);
}

/** Marks every hit in the book, the current one apart (LESE-416.1). */
export function useHitMarks(decorations: Decorations | null | undefined, hits: SearchHits | null) {
	const marks = hits?.marks;
	useEffect(() => decorations?.set("search", marks ?? []), [decorations, marks]);
	useEffect(
		() => decorations?.set("search-current", hits ? currentMarks(hits) : []),
		[decorations, hits],
	);
}
