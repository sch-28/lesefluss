import type { Point } from "./page-zoom";

/** A tap waits this long for a second one before it acts; e-ink has no double tap and no wait. */
export const DOUBLE_TAP_MS = 250;
export const DOUBLE_TAP_PX = 30;

export const isNear = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y) <= DOUBLE_TAP_PX;

/**
 * A mouse's clicks, which act at once instead of waiting for a second one (LESE-359): `isSecond`
 * tells the second of a pair, within a double tap's time and reach, from a click that starts one.
 */
export function clickPairs() {
	let first: { at: Point; time: number } | null = null;
	return {
		isSecond(at: Point, time: number) {
			const last = first;
			first = null;
			if (last && time - last.time <= DOUBLE_TAP_MS && isNear(last.at, at)) return true;
			first = { at, time };
			return false;
		},
		forget() {
			first = null;
		},
	};
}
