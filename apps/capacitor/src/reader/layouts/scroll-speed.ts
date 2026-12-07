/** Below this many viewports of text left in a direction, the next section is mounted there. */
export const FILL_VIEWPORTS = 2;
/** Px per ms; a fling at this speed crosses the two-viewport reach in a few frames, before a section is built and placed. */
export const FAST_PX_PER_MS = 2;
/** How far ahead a fast scroll mounts, so a fling stacked on a running one rarely meets the end of the mounted text. */
export const FAST_FILL_VIEWPORTS = 6;

export type ScrollSpeed = {
	scrolled(top: number): void;
	/** The layout's own scroll: the next reading starts here, its jump is no speed. */
	rebase(top: number): void;
	/**
	 * Viewports of text to keep mounted ahead. At idle always the base: a longer reach there
	 * would refill what the cap's trim just dropped, and fill and trim would chase each other.
	 */
	fillViewports(isIdle: boolean): number;
};

export function trackScrollSpeed(now: () => number = () => performance.now()): ScrollSpeed {
	let last: { top: number; at: number } | null = null;
	let speed = 0;
	return {
		scrolled(top) {
			const at = now();
			if (last && at > last.at) speed = Math.abs(top - last.top) / (at - last.at);
			last = { top, at };
		},
		rebase(top) {
			last = { top, at: now() };
			speed = 0;
		},
		fillViewports: (isIdle) =>
			!isIdle && speed >= FAST_PX_PER_MS ? FAST_FILL_VIEWPORTS : FILL_VIEWPORTS,
	};
}
