export interface WordRect {
	top: number;
	bottom: number;
	left: number;
	right: number;
}

export interface ToolbarPositionInput {
	startRect: WordRect;
	endRect: WordRect;
	toolbar: { width: number; height: number };
	viewport: { width: number; height: number };
	safeTop: number;
	safeBottom: number;
}

const EDGE = 12;
const GAP = 4;
// Must match .selection-handle in monochrome.css: 10px of hit-area padding above
// and below, and a 20px circle under the word's bar.
export const HANDLE_V_PAD = 10;
const HANDLE_CIRCLE = 20;
const HANDLE_REACH_ABOVE = HANDLE_V_PAD;
const HANDLE_REACH_BELOW = HANDLE_CIRCLE + HANDLE_V_PAD;

/**
 * Above the first selected line, else below the end handle, else pinned to the
 * bottom of the screen. Never overlaps a handle's hit area unless pinned.
 */
export function computeToolbarPosition({
	startRect,
	endRect,
	toolbar,
	viewport,
	safeTop,
	safeBottom,
}: ToolbarPositionInput): { top: number; left: number } {
	const minTop = safeTop + EDGE;
	const maxTop = viewport.height - safeBottom - EDGE - toolbar.height;

	const above = startRect.top - HANDLE_REACH_ABOVE - GAP - toolbar.height;
	const below = endRect.bottom + HANDLE_REACH_BELOW + GAP;
	let top: number;
	if (above >= minTop) top = above;
	else if (below <= maxTop) top = below;
	else top = maxTop;

	const centre =
		(Math.min(startRect.left, endRect.left) + Math.max(startRect.right, endRect.right)) / 2;
	const maxLeft = viewport.width - EDGE - toolbar.width;
	const left = Math.max(EDGE, Math.min(maxLeft, centre - toolbar.width / 2));

	return { top, left };
}

/**
 * Places a fixed `.selection-toolbar` over the selection's first and last line,
 * inside the safe-area insets its scroll-margin carries (see monochrome.css).
 */
export function placeToolbar(toolbar: HTMLElement, startRect: WordRect, endRect: WordRect) {
	const style = getComputedStyle(toolbar);
	const { top, left } = computeToolbarPosition({
		startRect,
		endRect,
		toolbar: { width: toolbar.offsetWidth, height: toolbar.offsetHeight },
		viewport: { width: window.innerWidth, height: window.innerHeight },
		safeTop: Math.max(Number.parseFloat(style.scrollMarginTop) || 0, browseStripBottom()),
		safeBottom: Number.parseFloat(style.scrollMarginBottom) || 0,
	});
	toolbar.style.top = `${top}px`;
	toolbar.style.left = `${left}px`;
}

const HANDLE_H_HALF = 22;

/** A `.selection-handle` at the start or end of `rect` (client px); hidden without one. */
export function placeHandle(
	el: HTMLElement | null,
	rect: DOMRect | undefined,
	edge: "start" | "end",
) {
	if (!el) return;
	el.style.display = rect ? "block" : "none";
	if (!rect) return;
	el.style.left = `${(edge === "start" ? rect.left : rect.right) - HANDLE_H_HALF}px`;
	el.style.top = `${rect.top - HANDLE_V_PAD}px`;
	el.style.setProperty("--bar-height", `${rect.height}px`);
}

/** The reader's browse strip stays uncovered: the toolbar goes below the selection instead. */
function browseStripBottom() {
	return document.querySelector("[data-browse-strip]")?.getBoundingClientRect().bottom ?? 0;
}
