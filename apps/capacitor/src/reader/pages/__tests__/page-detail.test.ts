import { describe, expect, it } from "vitest";
import { TILE_SIDE } from "../detail-tiles";
import { MAX_BITMAP_SIDE } from "../layout/fit";
import { type DetailWish, detailWishes, TILES_AREA, tileId } from "../page-detail";

const view = { width: 400, height: 800 };
const comic = { width: 2400, height: 3600 };
const pdf = { width: 600, height: 800 };

const pixels = (size: typeof comic, wish: DetailWish) =>
	wish.area.width * size.width * wish.scale * wish.area.height * size.height * wish.scale;

/** Whether the wished tiles cover `area` (page fractions) of page `index`, sampled on a grid. */
function covers(wishes: DetailWish[], index: number, area: DetailWish["area"]) {
	for (let i = 0; i <= 20; i++) {
		for (let j = 0; j <= 20; j++) {
			const x = area.x + (area.width * i) / 20;
			const y = area.y + (area.height * j) / 20;
			const hit = wishes.some(
				(w) =>
					w.index === index &&
					x >= w.area.x - 1e-9 &&
					x <= w.area.x + w.area.width + 1e-9 &&
					y >= w.area.y - 1e-9 &&
					y <= w.area.y + w.area.height + 1e-9,
			);
			if (!hit) return false;
		}
	}
	return true;
}

describe("detailWishes as tiles (LESE-281)", () => {
	it("wants nothing while the whole page bitmap is already as sharp as the screen", () => {
		const box = { x: 0, y: 0, width: 400, height: 600 };
		expect(detailWishes([{ index: 0, size: comic, box }], view, 2)).toEqual([]);
	});

	it("at 4x on a PDF page covers the view with tiles at the screen's density, nearest the centre first", () => {
		const box = { x: -600, y: -1200, width: 2400, height: 3200 };
		const wishes = detailWishes([{ index: 2, size: pdf, box }], view, 2);
		const inView = wishes.filter((w) => w.inView);
		expect(inView.length).toBeGreaterThan(0);
		for (const wish of wishes) {
			expect(wish.scale).toBeCloseTo(8, 2);
			expect(wish.area.width * pdf.width * wish.scale).toBeLessThanOrEqual(TILE_SIDE + 1);
			expect(wish.area.height * pdf.height * wish.scale).toBeLessThanOrEqual(TILE_SIDE + 1);
		}
		const seen = { x: 600 / 2400, y: 1200 / 3200, width: 400 / 2400, height: 800 / 3200 };
		expect(covers(inView, 2, seen)).toBe(true);
		expect(wishes.indexOf(inView[0])).toBe(0);
		expect(wishes.findIndex((w) => !w.inView)).not.toBeLessThan(inView.length);
		const total = wishes.reduce((sum, w) => sum + pixels(pdf, w), 0);
		expect(total).toBeLessThanOrEqual(TILES_AREA * 1.0001);
	});

	it("asks the same tiles where a small pan overlaps, so it only draws the new edge", () => {
		const at = (x: number) => [
			{ index: 0, size: pdf, box: { x, y: -1200, width: 2400, height: 3200 } },
		];
		const before = new Set(
			detailWishes(at(-600), view, 2)
				.filter((w) => w.inView)
				.map(tileId),
		);
		const after = detailWishes(at(-700), view, 2).filter((w) => w.inView);
		expect(after.filter((w) => before.has(tileId(w))).length).toBeGreaterThan(0);
	});

	it("never asks an image past its own pixels", () => {
		const box = { x: -800, y: -1000, width: 2000, height: 3000 };
		const wishes = detailWishes([{ index: 0, size: comic, box }], view, 2, 1);
		expect(wishes.length).toBeGreaterThan(0);
		for (const wish of wishes) expect(wish.scale).toBe(1);
	});

	it("drops the sharpness on a huge screen before the tiles in view pass the budget", () => {
		const huge = { width: 1000, height: 1000 };
		const box = { x: -4000, y: -4000, width: 10_000, height: 10_000 };
		const screen = { width: 2560, height: 1440 };
		const wishes = detailWishes([{ index: 0, size: huge, box }], screen, 2);
		const total = wishes.filter((w) => w.inView).reduce((sum, w) => sum + pixels(huge, w), 0);
		expect(total).toBeLessThanOrEqual(TILES_AREA * 1.0001);
		for (const wish of wishes)
			expect(Math.max(wish.area.width, wish.area.height) * 1000 * wish.scale).toBeLessThanOrEqual(
				MAX_BITMAP_SIDE,
			);
		expect(
			covers(
				wishes.filter((w) => w.inView),
				0,
				{ x: 0.4, y: 0.4, width: 0.256, height: 0.144 },
			),
		).toBe(true);
	});

	it("skips pages out of view and keeps its numbers stable across tiny moves", () => {
		const shown = (y: number) => [
			{ index: 0, size: comic, box: { x: -400, y: y - 1800, width: 1200, height: 1800 } },
			{ index: 1, size: comic, box: { x: -400, y, width: 1200, height: 1800 } },
		];
		expect(new Set(detailWishes(shown(1200), view, 2).map((wish) => wish.index))).toEqual(
			new Set([0]),
		);
		const nearBelow = detailWishes(shown(900), view, 2);
		expect(nearBelow.filter((w) => w.index === 1).every((w) => !w.inView)).toBe(true);
		expect(detailWishes(shown(-300), view, 2)).toEqual(detailWishes(shown(-300.00001), view, 2));
	});
});
