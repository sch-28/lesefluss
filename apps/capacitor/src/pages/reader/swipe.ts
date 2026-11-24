/** Movement under this is a tap, not a swipe. */
export const TAP_THRESHOLD_PX = 8;
/** With finger-follow, a swipe must cross this fraction of a page's width to commit. */
export const SWIPE_COMMIT_FRACTION = 0.22;
/** Without finger-follow there is no page to drag against, so a short flick must do. */
export const NO_FOLLOW_SWIPE_COMMIT_PX = 40;

/** The axis a drag locks to once it leaves the tap slop; null while it is still a tap. */
export function swipeAxis(dx: number, dy: number): "horizontal" | "vertical" | null {
	if (Math.abs(dx) < TAP_THRESHOLD_PX && Math.abs(dy) < TAP_THRESHOLD_PX) return null;
	return Math.abs(dx) > Math.abs(dy) ? "horizontal" : "vertical";
}

/** The page a released horizontal swipe turns to: 1 next, -1 previous, 0 snaps back. */
export function swipeTurn(dx: number, threshold: number): 1 | -1 | 0 {
	if (dx <= -threshold) return 1;
	if (dx >= threshold) return -1;
	return 0;
}
