import type { PageSize } from "../page-renderer";

/** Device pixels per CSS pixel at most: sharper costs memory a phone does not have. */
export const MAX_DPR = 2;
/** The bitmap area cap for one page: the parent plan's mobile `maxCanvasPixels`. */
export const MAX_BITMAP_AREA = 5_242_880;
/** Canvases taller or wider than this fail on some WebViews. */
export const MAX_BITMAP_SIDE = 4096;

/** The CSS size and scale that fit `page` whole into `box`. */
export function fitPage(page: PageSize, box: PageSize) {
	const scale = Math.max(0, Math.min(box.width / page.width, box.height / page.height));
	return { width: page.width * scale, height: page.height * scale, scale };
}

/** The scale a page shown at `cssScale` is drawn at: the screen's density, within the caps. */
export function bitmapScale(page: PageSize, cssScale: number, dpr: number): number {
	const density = Number.isFinite(dpr) ? Math.min(Math.max(dpr, 1), MAX_DPR) : 1;
	let scale = cssScale * density;
	const area = page.width * scale * page.height * scale;
	if (area > MAX_BITMAP_AREA) scale *= Math.sqrt(MAX_BITMAP_AREA / area);
	const side = Math.max(page.width, page.height) * scale;
	if (side > MAX_BITMAP_SIDE) scale *= MAX_BITMAP_SIDE / side;
	return scale;
}
