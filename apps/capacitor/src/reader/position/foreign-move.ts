import { baselinePx } from "./seek-baseline";
import type { KeptWord, PositionView } from "./types";

export { seekAndNote } from "./seek-baseline";

/** Part 2 §7.3, measured on the shown spot (E1) once there is one: its signed drift so far, so near scrolls add up across a rewrap of the kept word (LESE-325). */
const carried = new WeakMap<KeptWord, number>();

export function foreignDriftPx(view: PositionView, anchor: KeptWord) {
	const offset = view.offsetOf(anchor.word);
	if (offset === null) return Number.POSITIVE_INFINITY;
	return offset - baselinePx(anchor) + (carried.get(anchor) ?? 0);
}

/** A near foreign scroll moves the view anchor to `next` (E1), which carries the drift so far. */
export function followShown(view: PositionView, from: KeptWord, next: KeptWord) {
	carried.set(next, foreignDriftPx(view, from));
	return next;
}
