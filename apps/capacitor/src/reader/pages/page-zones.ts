/** Which third of the page view `x` falls in: -1 turns back, 1 forward, 0 is the middle. */
export function pageZone(rect: { left: number; width: number }, x: number): -1 | 0 | 1 {
	const third = (x - rect.left) / rect.width;
	if (third < 1 / 3) return -1;
	if (third > 2 / 3) return 1;
	return 0;
}

/** Further than this between press and release is a swipe or a fling, not a tap. */
export const TAP_SLOP_PX = 10;
/** A swipe turns once it went this far, mostly sideways. */
export const SWIPE_MIN_PX = 48;

/** What a finger or pointer did between press and release: a tap at a zone, a swipe, or nothing. */
export function gestureOf(
	rect: { left: number; width: number },
	start: { x: number; y: number },
	end: { x: number; y: number },
): { kind: "tap"; zone: -1 | 0 | 1 } | { kind: "swipe"; direction: -1 | 1 } | null {
	const dx = end.x - start.x;
	const dy = end.y - start.y;
	if (Math.hypot(dx, dy) <= TAP_SLOP_PX) return { kind: "tap", zone: pageZone(rect, end.x) };
	if (Math.abs(dx) >= SWIPE_MIN_PX && Math.abs(dx) > 2 * Math.abs(dy))
		return { kind: "swipe", direction: dx < 0 ? 1 : -1 };
	return null;
}

/** A press on a control, or on the note being written, which the page leaves alone. */
export const isOnButton = (event: { target: EventTarget | null }) =>
	event.target instanceof Element && event.target.closest("button, textarea") !== null;
