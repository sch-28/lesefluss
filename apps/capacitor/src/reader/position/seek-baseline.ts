import type { KeptWord, PositionView } from "./types";

/** Where the reader's own seek put a word: a view too short for its `offsetPx` puts it elsewhere (LESE-324). */
const landed = new WeakMap<KeptWord, number | null>();

export function seekAndNote(view: PositionView, to: KeptWord) {
	const target = view.seek(to);
	landed.set(to, view.offsetOf(to.word));
	return target;
}

/** Part 2 §7.1 content baseline: where the last aim put the word, else its kept offset (LESE-325). */
export const baselinePx = (anchor: KeptWord) => landed.get(anchor) ?? anchor.offsetPx;
