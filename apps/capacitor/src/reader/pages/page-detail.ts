import { type TiledPage, tilesIn, visiblePart } from "./detail-tiles";
import { bitmapScale, MAX_BITMAP_AREA, MAX_DPR } from "./layout/fit";
import type { PageRect } from "./page-content";
import type { PageSize } from "./page-renderer";

/** A page on screen: its size at scale 1 and its box in CSS px from the view's top left. */
export type ShownPage = { index: number; size: PageSize; box: PageRect };

/**
 * One tile of a page drawn sharper than its whole-page bitmap can be, at `scale`: column
 * `col`, row `row` of the page's grid at that scale. `inView` tiles are on screen, the
 * rest in the margin around it.
 */
export type DetailWish = {
	index: number;
	scale: number;
	area: PageRect;
	col: number;
	row: number;
	inView: boolean;
};

/** The tiles in view and in the margin together hold at most this many pixels. */
export const TILES_AREA = 2 * MAX_BITMAP_AREA;
/** The view grows by this share on each side, so a small pan stays sharp. */
const MARGIN = 0.25;
/** A whole-page bitmap this close to the sharpness wanted needs no detail. */
const SHARP_ENOUGH = 0.95;

export const tileId = ({ index, scale, col, row }: DetailWish) => `${index}:${scale}:${col}:${row}`;

const grown = (view: PageSize, margin: number): PageRect => ({
	x: -view.width * margin,
	y: -view.height * margin,
	width: view.width * (1 + 2 * margin),
	height: view.height * (1 + 2 * margin),
});

/**
 * For each page whose whole bitmap the caps keep blurrier than the screen shows it, the tiles
 * of its grid at the screen's density that cover the view (`inView`), then those in a margin
 * around it while they fit `TILES_AREA`, each list nearest the view's centre first. Past the
 * budget the scale drops for every page alike. The grid is fixed per scale, so a pan asks
 * for the same tiles where they overlap.
 */
export function detailWishes(
	pages: readonly ShownPage[],
	view: PageSize,
	dpr: number,
	sharpestAt = Number.POSITIVE_INFINITY,
): DetailWish[] {
	const density = Number.isFinite(dpr) ? Math.min(Math.max(dpr, 1), MAX_DPR) : 1;
	const onScreen = grown(view, 0);
	const wanted: { page: ShownPage; scale: number; whole: number }[] = [];
	let seenPixels = 0;
	for (const page of pages) {
		const { size, box } = page;
		if (box.width <= 0 || box.height <= 0 || size.width <= 0 || size.height <= 0) continue;
		const cssScale = box.width / size.width;
		const scale = Math.min(cssScale * density, sharpestAt);
		const whole = bitmapScale(size, cssScale, dpr);
		if (whole >= scale * SHARP_ENOUGH) continue;
		const seen = visiblePart(box, onScreen);
		if (!seen) continue;
		wanted.push({ page, scale, whole });
		seenPixels += seen.width * size.width * scale * seen.height * size.height * scale;
	}
	const centre = { x: view.width / 2, y: view.height / 2 };
	const tilesAt = (fit: number) => {
		const pages: TiledPage[] = [];
		for (const { page, scale: sharpest, whole } of wanted) {
			const scale = Math.round(sharpest * fit * 1000) / 1000;
			if (scale <= whole) continue;
			const grid = { width: page.size.width * scale, height: page.size.height * scale };
			pages.push({ index: page.index, box: page.box, scale, grid });
		}
		const shown = tilesIn(pages, onScreen, true, centre);
		return { pages, shown, pixels: shown.reduce((sum, tile) => sum + tile.pixels, 0) };
	};
	// Whole tiles reach past the view's edges by up to a tile: start at half the budget, then shrink.
	let fit = Math.min(1, Math.sqrt(TILES_AREA / 2 / Math.max(seenPixels, 1)));
	let tiles = tilesAt(fit);
	for (let tries = 0; tiles.pixels > TILES_AREA && tries < 8; tries++) {
		fit *= 0.95 * Math.sqrt(TILES_AREA / tiles.pixels);
		tiles = tilesAt(fit);
	}
	if (tiles.pixels > TILES_AREA) return [];
	const ids = new Set(tiles.shown.map(tileId));
	let budget = TILES_AREA - tiles.pixels;
	const wishes: DetailWish[] = tiles.shown.map(({ pixels: _, ...wish }) => wish);
	for (const { pixels, ...wish } of tilesIn(tiles.pages, grown(view, MARGIN), false, centre)) {
		if (ids.has(tileId(wish))) continue;
		if (pixels > budget) break;
		budget -= pixels;
		wishes.push(wish);
	}
	return wishes;
}
