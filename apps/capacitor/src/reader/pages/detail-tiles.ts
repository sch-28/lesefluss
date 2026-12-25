import type { PageRect } from "./page-content";
import type { DetailWish } from "./page-detail";

/** A tile's side in device px: a small pan needs a few new tiles, not a whole new view. */
export const TILE_SIDE = 1024;

/** A page to draw tiles of: its box on screen, and its size in device px at `scale`. */
export type TiledPage = {
	index: number;
	box: PageRect;
	scale: number;
	grid: { width: number; height: number };
};

/** The part of `box` inside `view`, as fractions of `box`. */
export function visiblePart(box: PageRect, view: PageRect): PageRect | null {
	const left = Math.max(box.x, view.x);
	const top = Math.max(box.y, view.y);
	const right = Math.min(box.x + box.width, view.x + view.width);
	const bottom = Math.min(box.y + box.height, view.y + view.height);
	if (right <= left || bottom <= top) return null;
	return {
		x: (left - box.x) / box.width,
		y: (top - box.y) / box.height,
		width: (right - left) / box.width,
		height: (bottom - top) / box.height,
	};
}

/** The first and last tile a page side `side` px long has from fraction `from` to `to`. */
function span(from: number, to: number, side: number) {
	const last = Math.max(0, Math.ceil(side / TILE_SIDE) - 1);
	return {
		first: Math.min(Math.floor((from * side) / TILE_SIDE), last),
		last: Math.min(Math.ceil((to * side) / TILE_SIDE) - 1, last),
	};
}

/** A tile as page fractions, one px wider and taller than its share so neighbours meet without a seam. */
function tileArea({ grid }: TiledPage, col: number, row: number): PageRect {
	const left = col * TILE_SIDE;
	const top = row * TILE_SIDE;
	return {
		x: left / grid.width,
		y: top / grid.height,
		width: (Math.min(left + TILE_SIDE + 1, grid.width) - left) / grid.width,
		height: (Math.min(top + TILE_SIDE + 1, grid.height) - top) / grid.height,
	};
}

type Tile = DetailWish & { pixels: number };

/** The tiles of `pages` inside `around` (CSS px, as their boxes), nearest `centre` first. */
export function tilesIn(
	pages: readonly TiledPage[],
	around: PageRect,
	inView: boolean,
	centre: { x: number; y: number },
): Tile[] {
	const found: (Tile & { distance: number })[] = [];
	for (const page of pages) {
		const { index, box, scale, grid } = page;
		const part = visiblePart(box, around);
		if (!part) continue;
		const cols = span(part.x, part.x + part.width, grid.width);
		const rows = span(part.y, part.y + part.height, grid.height);
		for (let row = rows.first; row <= rows.last; row++) {
			for (let col = cols.first; col <= cols.last; col++) {
				const area = tileArea(page, col, row);
				const pixels = area.width * grid.width * area.height * grid.height;
				const x = box.x + (area.x + area.width / 2) * box.width - centre.x;
				const y = box.y + (area.y + area.height / 2) * box.height - centre.y;
				const distance = Math.hypot(x, y);
				found.push({ index, scale, area, col, row, inView, pixels, distance });
			}
		}
	}
	return found.sort((a, b) => a.distance - b.distance).map(({ distance: _, ...tile }) => tile);
}
