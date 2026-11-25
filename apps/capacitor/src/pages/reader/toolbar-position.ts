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
	/** Height of the platform's own floating selection menu; 0 where none shows. */
	systemMenu?: number;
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
 * Android's floating ActionMode menu over a native selection: a 48dp row with an 8dp margin on
 * both sides. It goes above the selection when that much room is left under the status bar, else
 * below the end handle (android.widget.FloatingToolbar).
 */
export const ANDROID_SELECTION_MENU = 64;
/**
 * Chromium anchors that menu to the selected line's box, which starts above the word's text box
 * by half the extra line spacing: up to 14px at the widest spacing. Within this band the menu's
 * side can't be told from the word, so the toolbar takes the slot that clears it on both sides.
 */
const LINE_BOX_SLACK = 16;

/**
 * Above the first selected line, else below the end handle, else pinned to the
 * bottom of the screen. Never overlaps a handle's hit area unless pinned. A
 * system menu takes the slot the platform picks: above it the toolbar goes below
 * the selection, else over the menu; below it the toolbar goes under the menu.
 */
export function computeToolbarPosition({
	startRect,
	endRect,
	toolbar,
	viewport,
	safeTop,
	safeBottom,
	systemMenu = 0,
}: ToolbarPositionInput): { top: number; left: number } {
	const minTop = safeTop + EDGE;
	const maxTop = viewport.height - safeBottom - EDGE - toolbar.height;

	const above = startRect.top - HANDLE_REACH_ABOVE - GAP - toolbar.height;
	const below = endRect.bottom + HANDLE_REACH_BELOW + GAP;
	const fitsAbove = (t: number) => t >= minTop;
	const fitsBelow = (t: number) => t <= maxTop;
	const roomAbove = startRect.top - safeTop;
	let top: number;
	if (systemMenu === 0) {
		top = fitsAbove(above) ? above : fitsBelow(below) ? below : maxTop;
	} else if (roomAbove >= systemMenu + LINE_BOX_SLACK) {
		const overMenu = startRect.top - systemMenu - GAP - toolbar.height;
		top = fitsBelow(below) ? below : fitsAbove(overMenu) ? overMenu : maxTop;
	} else {
		const underMenu = below + systemMenu;
		const menuBelow = roomAbove < systemMenu;
		top = menuBelow && fitsAbove(above) ? above : fitsBelow(underMenu) ? underMenu : maxTop;
	}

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
export function placeToolbar(
	toolbar: HTMLElement,
	startRect: WordRect,
	endRect: WordRect,
	systemMenu = 0,
) {
	const style = getComputedStyle(toolbar);
	const { top, left } = computeToolbarPosition({
		startRect,
		endRect,
		toolbar: { width: toolbar.offsetWidth, height: toolbar.offsetHeight },
		viewport: { width: window.innerWidth, height: window.innerHeight },
		safeTop: Number.parseFloat(style.scrollMarginTop) || 0,
		safeBottom: Number.parseFloat(style.scrollMarginBottom) || 0,
		systemMenu,
	});
	toolbar.style.top = `${top}px`;
	toolbar.style.left = `${left}px`;
}
