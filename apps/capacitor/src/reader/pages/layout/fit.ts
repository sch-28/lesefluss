import type { PageFit } from "@/services/page-fit";
import type { PageSize } from "../page-renderer";

/** Device pixels per CSS pixel at most: sharper costs memory a phone does not have. */
export const MAX_DPR = 2;
/** The bitmap area cap for one page: the parent plan's mobile `maxCanvasPixels`. */
export const MAX_BITMAP_AREA = 5_242_880;
/** Canvases taller or wider than this fail on some WebViews. */
export const MAX_BITMAP_SIDE = 4096;
/** Fit width on a desktop stops here: a page wider than this reads worse, not better. */
export const MAX_FIT_WIDTH = 1000;

/**
 * The CSS size and scale of `page` at 100 %: whole in `box`, as wide or as tall
 * as it allows, or at the page's own size. `pages` side by side share it, each up
 * to the width cap.
 */
export function fitPage(page: PageSize, box: PageSize, fit: PageFit = "page", pages = 1) {
	const across = Math.min(box.width, MAX_FIT_WIDTH * pages) / page.width;
	const down = box.height / page.height;
	const scaleOf = { page: Math.min(across, down), width: across, height: down, original: 1 };
	const scale = Math.max(0, scaleOf[fit]);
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
