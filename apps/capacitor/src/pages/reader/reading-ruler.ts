type Box = { left: number; right: number; top: number; bottom: number };
type Rect = Box & { height: number };

/** Page mode's column grid (PageGeometry), relative to the clip's left edge. */
export type RulerColumns = { stride: number; width: number };

export type RulerBand = { top: number; height: number; left: number; width: number };

/**
 * Where the band goes, in the coordinates of `rects` and `clip`. Uses the
 * fragment whose centre lies in the clip (a word hyphenated across page columns
 * has one per column); null when no fragment is on screen.
 *
 * Two lines are the word's and the next; three put the word's in the middle.
 * Vertically the band stays inside the clip. Horizontally it covers `column`
 * (scroll mode's text block), or with `columns` the page column holding the
 * fragment, so a two-page spread marks one page only.
 */
export function rulerBand(
	rects: readonly Rect[],
	clip: Box,
	column: Box,
	lineHeight: number,
	lines: number,
	columns: RulerColumns | null = null,
): RulerBand | null {
	const rect = rects.find((r) => {
		const x = (r.left + r.right) / 2;
		const y = (r.top + r.bottom) / 2;
		return x >= clip.left && x <= clip.right && y >= clip.top && y <= clip.bottom;
	});
	if (!rect) return null;
	const lineTop = rect.top - (lineHeight - rect.height) / 2;
	const above = lines >= 3 ? 1 : 0;
	const top = Math.max(clip.top, lineTop - above * lineHeight);
	const bottom = Math.min(clip.bottom, lineTop + (Math.max(1, lines) - above) * lineHeight);
	if (columns && columns.stride > 0) {
		const centre = (rect.left + rect.right) / 2;
		const left = clip.left + Math.floor((centre - clip.left) / columns.stride) * columns.stride;
		return { top, height: bottom - top, left, width: columns.width };
	}
	return { top, height: bottom - top, left: column.left, width: column.right - column.left };
}
