import type { PageTurnStyle } from "@lesefluss/core";

/** A drag released past this share of the page's width turns it. */
export const COMMIT_SHARE = 1 / 3;
/** A release this fast in the drag's direction turns the page however short the drag. */
export const FLICK_PX_PER_MS = 0.5;
export const FLICK_MIN_PX = 24;
export const SETTLE_MS = 200;

/** Where the page being left and the page coming in lie, in px, while a drag holds them `dx` across. */
export type DragLayers = { leaving: number; coming: number; isLeavingOnTop: boolean };

/**
 * Both pages follow the finger the way it moves. Slide moves both together. Page keeps the
 * lower page still: going forward the page being left is lifted off the next one, going back the
 * one coming in is laid over the page being left. `dx` is never on the other side of 0 than the
 * way the drag started (see `clampDrag`).
 */
export function dragLayers(
	style: PageTurnStyle,
	isForward: boolean,
	dx: number,
	width: number,
	way: 1 | -1,
): DragLayers {
	const beside = dx - way * width;
	if (style === "slide") return { leaving: dx, coming: beside, isLeavingOnTop: true };
	return isForward
		? { leaving: dx, coming: 0, isLeavingOnTop: true }
		: { leaving: 0, coming: beside, isLeavingOnTop: false };
}

/** The drag's travel held to the way it started and to one page. */
export function clampDrag(dx: number, way: 1 | -1, width: number): number {
	return way > 0 ? Math.min(Math.max(dx, 0), width) : Math.max(Math.min(dx, 0), -width);
}

/** Whether a drag let go at `dx` with `velocity` (px per ms, signed) completes the turn. */
export function releaseTurns(dx: number, velocity: number, width: number): boolean {
	if (Math.abs(dx) >= width * COMMIT_SHARE) return true;
	const isFlick = Math.sign(velocity) === Math.sign(dx) && Math.abs(velocity) >= FLICK_PX_PER_MS;
	return isFlick && Math.abs(dx) >= FLICK_MIN_PX;
}

/** A finger resting this long before it lifts let go of the page, not flicked it. */
const FLICK_HOLD_MS = 80;

/** A finger's speed over its last move, px per ms; 0 once it rested before `now`. */
export function createVelocity() {
	let last: { x: number; t: number } | null = null;
	let velocity = 0;
	return {
		add(x: number, t: number) {
			if (last && t > last.t) velocity = (x - last.x) / (t - last.t);
			last = { x, t };
		},
		get: (now: number) => (last && now - last.t > FLICK_HOLD_MS ? 0 : velocity),
	};
}
