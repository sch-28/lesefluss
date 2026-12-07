import type { DrawnPage } from "./page-renderer";

/** Whether `page` already shows what a draw at `scale` would. */
export function drawsSameAt(page: DrawnPage, scale: number): boolean {
	if (page.anyScale || page.scale === scale) return true;
	const sharpest = page.sharpestAt ?? Number.POSITIVE_INFINITY;
	return page.scale >= sharpest && scale >= sharpest;
}

/** About a second at 60 Hz: an old page still on screen after that is freed anyway. */
const RELEASE_WAIT_FRAMES = 60;

/**
 * Frees a redrawn page's old pixels once the new page took its place on screen: freed while
 * still shown, it would flash blank until the next render swaps it out (LESE-342).
 */
export function releaseOnceDetached(page: DrawnPage) {
	if (!page.element.isConnected || typeof requestAnimationFrame !== "function")
		return page.release();
	let frames = 0;
	const check = () => {
		if (page.element.isConnected && ++frames < RELEASE_WAIT_FRAMES) requestAnimationFrame(check);
		// Its own task: freeing a large page in the frame that shows the new one makes that frame a long task (LESE-344).
		else setTimeout(page.release);
	};
	requestAnimationFrame(check);
}
