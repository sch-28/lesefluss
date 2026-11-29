import { clampWord } from "../../pages/reader/external-position";
import { countPosition } from "../../services/telemetry/position-counts";
import { baselinePx } from "./seek-baseline";
import type { KeptWord, PositionView } from "./types";

/** Part 2 §7.1 content check: a user scroll that left the shown word within this moved nothing. */
export const MOVE_PX = 4;

/** Part 2 §7.1 content check: a scroll that leaves the shown word at its offset moved nothing, nor at the end of the book one that leaves it visible below the top word. */
export function isUnmoved(view: PositionView, anchor: KeptWord, to: KeptWord): boolean {
	const offset = view.offsetOf(anchor.word);
	if (offset === null) return false;
	if (Math.abs(offset - baselinePx(anchor)) < MOVE_PX) return true;
	const clamped = to.word < anchor.word && offset < view.height() && (view.atEnd?.() ?? false);
	if (clamped) countPosition("endOfBook");
	return clamped;
}

export function sampledWord(view: PositionView | null, wordCount: number): KeptWord | undefined {
	const sample = view?.sample();
	return sample
		? { word: clampWord(sample.word, wordCount), offsetPx: sample.offsetPx }
		: undefined;
}
