import type { KeptWord, PositionView } from "./types";

/** Where the reader's own seek put a word: a view too short for its `offsetPx` puts it elsewhere (LESE-324). */
const landed = new WeakMap<KeptWord, number | null>();

export function seekAndNote(view: PositionView, to: KeptWord) {
	const target = view.seek(to);
	landed.set(to, view.offsetOf(to.word));
	return target;
}

/** Part 2 §7.3: how far a foreign scroll moved the kept word from where the reader's seek showed it. */
export function foreignMovedPx(view: PositionView, kept: KeptWord) {
	const offset = view.offsetOf(kept.word);
	if (offset === null) return Number.POSITIVE_INFINITY;
	return Math.abs(offset - (landed.get(kept) ?? kept.offsetPx));
}
