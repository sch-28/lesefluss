import { MAX_BITMAP_AREA } from "./layout/fit";
import type { PageRect } from "./page-content";
import { type DetailWish, tileId } from "./page-detail";
import type { DrawnArea, PageRenderer } from "./page-renderer";

export type PageDetail = { id: string; element: HTMLElement; area: PageRect };

/** Tiles drawn at once: pdf.js paints on the main thread, so more only queue there. */
const LANES = 2;
/** Drawn tiles kept, those out of view freed oldest first past this; a phone holds it beside its pages. */
const KEPT_AREA = 3 * MAX_BITMAP_AREA;

type Drawn = { wish: DetailWish; drawn: DrawnArea; usedAt: number };

const areaOf = ({ element }: DrawnArea) =>
	element instanceof HTMLCanvasElement ? element.width * element.height : 0;

const overlaps = (a: PageRect, b: PageRect) =>
	a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/**
 * Draws the tiles `want` names, the first first, `LANES` at once, and keeps them: a pan
 * draws only tiles it has not drawn yet, and panning back finds them. A tile drawn at
 * another scale stays under the view until every tile in view at the new one is drawn.
 * Null wishes hold what is shown and stop every draw underway: a zoom still moving makes
 * anything drawn for it stale. A page no longer wished for loses its tiles.
 */
export function createTileDrawer(
	drawArea: NonNullable<PageRenderer["drawArea"]>,
	onChange: () => void,
	{ free = (drawn: DrawnArea) => drawn.release(), keptArea = KEPT_AREA } = {},
) {
	const drawn = new Map<string, Drawn>();
	const running = new Map<string, AbortController>();
	/** Tiles that failed, or of a page that lays itself out: not asked again, the whole page shows. */
	const undrawable = new Set<string>();
	let wanted: DetailWish[] = [];
	let clock = 0;

	const drop = (id: string) => {
		const tile = drawn.get(id);
		if (!tile) return;
		drawn.delete(id);
		free(tile.drawn);
	};

	/** The old scale's tiles go once the view is whole at the new one, or when they are off it. */
	const tidy = () => {
		const pages = new Map<number, DetailWish[]>();
		for (const wish of wanted) pages.set(wish.index, [...(pages.get(wish.index) ?? []), wish]);
		for (const [id, { wish }] of drawn) {
			const now = pages.get(wish.index);
			if (!now) {
				drop(id);
				continue;
			}
			if (now[0].scale === wish.scale) continue;
			const inView = now.filter((w) => w.inView);
			const isWhole = inView.every((w) => drawn.has(tileId(w)));
			if (isWhole || !inView.some((w) => overlaps(w.area, wish.area))) drop(id);
		}
		const wantedIds = new Set(wanted.map(tileId));
		let total = 0;
		for (const tile of drawn.values()) total += areaOf(tile.drawn);
		const spare = [...drawn.entries()]
			.filter(([id]) => !wantedIds.has(id))
			.sort(([, a], [, b]) => a.usedAt - b.usedAt);
		for (const [id, tile] of spare) {
			if (total <= keptArea) break;
			total -= areaOf(tile.drawn);
			drop(id);
		}
	};

	const pump = () => {
		for (const wish of wanted) {
			if (running.size >= LANES) return;
			const id = tileId(wish);
			if (drawn.has(id) || running.has(id) || undrawable.has(id)) continue;
			const abort = new AbortController();
			running.set(id, abort);
			drawArea(wish.index, wish.scale, wish.area, abort.signal).then(
				(area) => {
					if (running.get(id) === abort) running.delete(id);
					if (!area) {
						if (abort.signal.aborted) return;
						undrawable.add(id);
						return pump();
					}
					if (abort.signal.aborted) return area.release();
					drawn.set(id, { wish, drawn: area, usedAt: ++clock });
					tidy();
					onChange();
					pump();
				},
				() => {
					if (running.get(id) === abort) running.delete(id);
					if (abort.signal.aborted) return;
					undrawable.add(id);
					pump();
				},
			);
		}
	};

	const stop = (id: string) => {
		running.get(id)?.abort();
		running.delete(id);
	};

	return {
		want(wishes: readonly DetailWish[] | null) {
			if (wishes === null) {
				for (const id of [...running.keys()]) stop(id);
				return;
			}
			wanted = [...wishes];
			const ids = new Set(wanted.map(tileId));
			for (const id of [...running.keys()]) if (!ids.has(id)) stop(id);
			clock++;
			for (const id of ids) {
				const tile = drawn.get(id);
				if (tile) tile.usedAt = clock;
			}
			const before = drawn.size;
			tidy();
			if (drawn.size !== before) onChange();
			pump();
		},
		/** Page `index`'s tiles, those of an old scale first, so the new ones lie over them. */
		shown(index: number): PageDetail[] {
			const scale = wanted.find((wish) => wish.index === index)?.scale;
			return [...drawn.entries()]
				.filter(([, { wish }]) => wish.index === index)
				.sort(([, a], [, b]) => +(a.wish.scale === scale) - +(b.wish.scale === scale))
				.map(([id, { drawn: area }]) => ({ id, element: area.element, area: area.area }));
		},
		/** Stops every draw and frees every tile; the drawer can be wished at again. */
		clear() {
			undrawable.clear();
			for (const id of [...running.keys()]) stop(id);
			for (const id of [...drawn.keys()]) drop(id);
			wanted = [];
		},
	};
}
