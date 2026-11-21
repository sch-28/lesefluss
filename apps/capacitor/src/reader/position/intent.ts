/** What closed a scroll: the user's own movement, the reader's own aim, or neither. */
export type ScrollVerdict = "user" | "aimed" | "none";

export type Intent = {
	/** touchstart or a mouse button down. */
	press(): void;
	/** The matching touchend, touchcancel or button up. */
	release(): ScrollVerdict;
	wheel(): void;
	key(): void;
	scroll(): void;
	scrollEnd(top: number): ScrollVerdict;
	/** The reader scrolls itself to `top`; a scroll end there is its own, not the user's. */
	aim(top: number): void;
	/** A finger is down or a user scroll has not ended yet (a fling): no re-aim now. */
	inGesture(): boolean;
	/** A jump or relayout: an open window that has not moved anything closes. */
	interrupt(): void;
};

const AIM_TOLERANCE_PX = 1;

/**
 * Attributes scroll ends by input and by target, never by a one-shot suppress
 * flag (LESE-59: a leftover flag swallowed the user's next scroll end). User
 * input always clears the aim, so an aim whose scroll end never came cannot
 * claim a later one.
 */
export function createIntent(): Intent {
	let presses = 0;
	let open = false;
	let moved = false;
	let endWhilePressed = false;
	let aim: number | null = null;

	const openWindow = () => {
		aim = null;
		if (!open) {
			open = true;
			moved = false;
		}
	};

	const close = (): ScrollVerdict => {
		const verdict = moved ? "user" : "none";
		open = false;
		moved = false;
		endWhilePressed = false;
		return verdict;
	};

	return {
		press() {
			presses++;
			openWindow();
		},
		release() {
			if (presses === 0) return "none";
			presses--;
			if (presses > 0 || !open) return "none";
			// A tap that stops a fling keeps the window: the fling's end is still to come.
			if (endWhilePressed || !moved) return close();
			return "none";
		},
		wheel: openWindow,
		key: openWindow,
		scroll() {
			if (!open) return;
			moved = true;
			endWhilePressed = false;
		},
		scrollEnd(top) {
			if (open) {
				if (presses > 0) {
					endWhilePressed = moved;
					return "none";
				}
				return close();
			}
			if (aim !== null && Math.abs(top - aim) <= AIM_TOLERANCE_PX) {
				aim = null;
				return "aimed";
			}
			return "none";
		},
		aim(top) {
			if (open) close();
			aim = top;
		},
		inGesture: () => presses > 0 || (open && moved),
		interrupt() {
			if (open && !moved && presses === 0) close();
		},
	};
}
