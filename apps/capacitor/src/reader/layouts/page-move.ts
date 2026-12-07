/**
 * Readest's paginator limit: past it, a transform on one wide composited layer
 * can freeze Blink for about a second at high DPR on Android.
 */
export const TRANSFORM_LIMIT_PX = 20_000;

const TURN_MS = 200;
const TURN_TRANSITION = `transform ${TURN_MS}ms ease-out`;

export type StripMover = {
	/** Shows page `page` of a chunk `pages` pages of `stride` px wide; returns how long it slides. */
	move(page: number, pages: number, stride: number, animate: boolean): number;
	reset(): void;
};

/**
 * Moves the strip by transform, or for a chunk wider than the limit by the
 * clip's scroll offset, uncomposited and never animated. The clip's
 * `data-move` names the way in use. In transform mode the clip keeps its
 * `overflow: clip`, so nothing else can scroll it. A right-to-left section's
 * pages lie to the left of its first, so it moves the other way.
 */
export function createStripMover(strip: HTMLElement, clip: HTMLElement, rtl = () => false) {
	let isScrolled = false;
	const reset = () => {
		strip.style.transition = "";
		strip.style.transform = "";
		strip.style.willChange = "";
		clip.scrollLeft = 0;
		clip.style.overflow = "";
		isScrolled = false;
	};
	return {
		move(page, pages, stride, animate) {
			const byScroll = pages * stride > TRANSFORM_LIMIT_PX;
			const offset = rtl() ? page * stride : -page * stride;
			clip.dataset.move = byScroll ? "scroll" : "transform";
			if (byScroll) {
				strip.style.transition = "none";
				strip.style.transform = "";
				strip.style.willChange = "auto";
				clip.style.overflow = "hidden";
				clip.scrollLeft = -offset;
				isScrolled = true;
				return 0;
			}
			// Resetting between two transforms reads scrollLeft back through a layout
			// flush with the transform cleared, so the turn would animate from page 0.
			if (isScrolled) reset();
			strip.style.transition = animate ? TURN_TRANSITION : "none";
			strip.style.transform = `translateX(${offset}px)`;
			return animate ? TURN_MS : 0;
		},
		reset,
	} satisfies StripMover;
}
