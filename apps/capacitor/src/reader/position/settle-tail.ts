import type { Schedule } from "./save-writer";
import type { KeptWord } from "./types";

/** Part 2 §7.1 `closing`: how long a user scroll's end waits for a scroll that continues it. */
export const TAIL_MS = 150;

type Pending = { cancel: () => void; scrolled: boolean; to?: KeptWord };

/**
 * The deferred settle of a user scroll's end, or of a page turn while its page slides in. A scroll
 * inside the tail continues the gesture (a move and straight back is one gesture that moved nothing).
 * The caller takes a pending end and settles it before anything builds on the position, or drops it
 * when a move replaces it. Without a scheduler an end settles at once.
 */
export function createSettleTail(
	schedule: Schedule | undefined,
	settle: (scrolled: boolean, to?: KeptWord) => void,
) {
	let pending: Pending | null = null;
	const take = () => {
		const was = pending;
		was?.cancel();
		pending = null;
		return was && { scrolled: was.scrolled, to: was.to };
	};
	return {
		/** A scroll's tail is still its gesture; a turn's slide is not. */
		isScrolling: () => pending?.scrolled === true,
		isPending: () => pending !== null,
		isTurning: () => pending?.scrolled === false,
		/** Defers the settle by `ms`; false when it has to run now. A page turn: `scrolled` false, `to` its page. */
		start(scrolled = true, ms = TAIL_MS, to?: KeptWord): boolean {
			if (!schedule || ms <= 0) return false;
			take();
			const cancel = schedule(() => {
				pending = null;
				settle(scrolled, to);
			}, ms);
			pending = { cancel, scrolled, to };
			return true;
		},
		/** Cancels the tail; what was pending, so the caller settles it now or drops it. */
		take,
	};
}
