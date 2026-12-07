import type { AfterInputFrames, Intent, ScrollVerdict } from "./types";

const AIM_TOLERANCE_PX = 1;
/** A wheel or key window with no user scroll this long after its input closes (part 2 §7.1 armed quiet rule). */
export const ARMED_QUIET_MS = 1000;
/** A press held this long when a scroll ends is likely stuck (a missed touchend): the end commits a checkpoint. */
export const MAX_IDLE_LIVE_MS = 3000;

/**
 * Attributes scroll ends by input and by target, never by a one-shot suppress
 * flag (LESE-59: a leftover flag swallowed the user's next scroll end). User
 * input always clears the aim, so an aim whose scroll end never came cannot
 * claim a later one.
 */
export function createIntent(
	now: () => number = Date.now,
	afterInputFrames?: AfterInputFrames,
): Intent {
	let presses = 0;
	let open = false;
	let moved = false;
	let endWhilePressed = false;
	let aim: number | null = null;
	let inputAt = Number.NEGATIVE_INFINITY;
	let inputLanded = true;
	let inputToken = 0;
	let heldSince = Number.NEGATIVE_INFINITY;

	const openWindow = () => {
		aim = null;
		if (!open) {
			open = true;
			moved = false;
		}
	};

	const armInput = () => {
		openWindow();
		inputAt = now();
		if (!afterInputFrames) return;
		inputLanded = false;
		const token = ++inputToken;
		afterInputFrames(() => {
			if (token === inputToken) inputLanded = true;
		});
	};

	// Without it, a wheel at the book's end would stay armed and claim the next follow or relayout scroll.
	const expireArmed = () => {
		if (open && presses === 0 && !moved && inputLanded && now() - inputAt > ARMED_QUIET_MS) close();
	};

	const close = (ended = false): ScrollVerdict => {
		const verdict = moved || ended ? "user" : "none";
		open = false;
		moved = false;
		endWhilePressed = false;
		return verdict;
	};

	return {
		press() {
			if (presses === 0) heldSince = now();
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
		wheel: armInput,
		key: armInput,
		scroll() {
			expireArmed();
			if (!open) {
				// A jump closed the window under a finger that keeps dragging (§17 I6c).
				// This may be the jump's own scroll, so the aim stays to claim its end.
				if (presses === 0) return;
				const pending = aim;
				openWindow();
				aim = pending;
			}
			moved = true;
			endWhilePressed = false;
		},
		scrollEnd(top) {
			expireArmed();
			const atAim = aim !== null && Math.abs(top - aim) <= AIM_TOLERANCE_PX;
			if (open) {
				if (presses > 0) {
					if (atAim) {
						aim = null;
						moved = false;
						endWhilePressed = false;
						return "aimed";
					}
					if (moved && now() - heldSince >= MAX_IDLE_LIVE_MS) {
						moved = false;
						endWhilePressed = false;
						return "user";
					}
					endWhilePressed = moved;
					return "none";
				}
				// A scroll end follows a scroll, but at 1 fps Chrome can deliver it before that scroll's event.
				if (!atAim) return close(true);
				// A re-aim's own end inside a window: the user's scroll is still to come.
				aim = null;
				moved = false;
				return "aimed";
			}
			// An end elsewhere during the reader's own scroll is not told apart from that scroll.
			if (!atAim) return aim === null ? "foreign" : "none";
			aim = null;
			return "aimed";
		},
		resume() {
			openWindow();
			moved = true;
		},
		aim(top) {
			if (open) close();
			aim = top;
		},
		reaim(top) {
			aim = top;
		},
		rested() {
			aim = null;
		},
		inGesture: () => {
			expireArmed();
			return presses > 0 || (open && moved);
		},
		takeOpenScroll: () => open && moved && close() === "user",
		detach() {
			const took = open && moved;
			close();
			presses = 0;
			return took;
		},
	};
}
