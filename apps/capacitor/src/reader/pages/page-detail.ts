import { bitmapScale, MAX_BITMAP_AREA, MAX_BITMAP_SIDE, MAX_DPR } from "./layout/fit";
import type { PageRect } from "./page-content";
import type { PageSize } from "./page-renderer";

/** A page on screen: its size at scale 1 and its box in CSS px from the view's top left. */
export type ShownPage = { index: number; size: PageSize; box: PageRect };

/** The part of a page to draw sharper than its whole-page bitmap can be, at `scale`. */
export type DetailWish = { index: number; scale: number; area: PageRect };

/** The view grows by this share on each side, so a small pan stays sharp. */
const MARGIN = 0.25;
/** A whole-page bitmap this close to the sharpness wanted needs no detail. */
const SHARP_ENOUGH = 0.95;
const STEP = 1e-4;

const down = (value: number) => Math.floor(value / STEP) * STEP;
const up = (value: number) => Math.ceil(value / STEP) * STEP;

/** The part of `box` inside `view`, as fractions of `box`, rounded outward to a stable step. */
function visiblePart(box: PageRect, view: PageRect): PageRect | null {
	const left = Math.max(box.x, view.x);
	const top = Math.max(box.y, view.y);
	const right = Math.min(box.x + box.width, view.x + view.width);
	const bottom = Math.min(box.y + box.height, view.y + view.height);
	if (right <= left || bottom <= top) return null;
	const x = down((left - box.x) / box.width);
	const y = down((top - box.y) / box.height);
	return {
		x,
		y,
		width: Math.min(1, up((right - box.x) / box.width)) - x,
		height: Math.min(1, up((bottom - box.y) / box.height)) - y,
	};
}

/** The sharpest `scale` the part `area` of a page of `size` may be drawn at within the bitmap caps. */
function cappedScale(size: PageSize, area: PageRect, scale: number) {
	const width = area.width * size.width;
	const height = area.height * size.height;
	const byArea = Math.sqrt(MAX_BITMAP_AREA / (width * height));
	return Math.min(scale, byArea, MAX_BITMAP_SIDE / Math.max(width, height));
}

/**
 * For each page whose whole bitmap the caps keep blurrier than the screen shows it, the part
 * in view (with a margin when it fits the caps) at the screen's density: the detail pdf.js
 * draws over a capped page (PDFPageDetailView).
 */
export function detailWishes(
	pages: readonly ShownPage[],
	view: PageSize,
	dpr: number,
	sharpestAt = Number.POSITIVE_INFINITY,
): DetailWish[] {
	const density = Number.isFinite(dpr) ? Math.min(Math.max(dpr, 1), MAX_DPR) : 1;
	const wishes: DetailWish[] = [];
	for (const { index, size, box } of pages) {
		if (box.width <= 0 || box.height <= 0 || size.width <= 0 || size.height <= 0) continue;
		const cssScale = box.width / size.width;
		const wanted = Math.min(cssScale * density, sharpestAt);
		const whole = bitmapScale(size, cssScale, dpr);
		if (whole >= wanted * SHARP_ENOUGH) continue;
		for (const margin of [MARGIN, 0]) {
			const grown = {
				x: -view.width * margin,
				y: -view.height * margin,
				width: view.width * (1 + 2 * margin),
				height: view.height * (1 + 2 * margin),
			};
			const area = visiblePart(box, grown);
			if (!area) break;
			const scale = cappedScale(size, area, wanted);
			if (scale < wanted * SHARP_ENOUGH && margin > 0) continue;
			if (scale > whole) wishes.push({ index, scale: Math.round(scale * 1000) / 1000, area });
			break;
		}
	}
	return wishes;
}
