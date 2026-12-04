import { describe, expect, it } from "vitest";
import { MAX_BITMAP_AREA, MAX_BITMAP_SIDE } from "../layout/fit";
import { detailWishes } from "../page-detail";

const view = { width: 400, height: 800 };
const comic = { width: 2400, height: 3600 };

const areaPx = (size: typeof comic, scale: number, area: { width: number; height: number }) =>
	area.width * size.width * scale * area.height * size.height * scale;

describe("detailWishes (LESE-347)", () => {
	it("wants nothing while the whole page bitmap is already as sharp as the screen", () => {
		const box = { x: 0, y: 0, width: 400, height: 600 };
		expect(detailWishes([{ index: 0, size: comic, box }], view, 2)).toEqual([]);
	});

	it("at 3x on a 2400 px page draws only the part in view (with a margin) at the screen's density, within the caps", () => {
		const box = { x: -400, y: -1000, width: 1200, height: 1800 };
		const [wish] = detailWishes([{ index: 3, size: comic, box }], view, 2);
		expect(wish.index).toBe(3);
		expect(wish.scale).toBeCloseTo(1, 2);
		expect(wish.area.x).toBeCloseTo(0.25, 3);
		expect(wish.area.width).toBeCloseTo(1 / 2, 3);
		expect(wish.area.y).toBeGreaterThanOrEqual(0.44);
		expect(wish.area.y + wish.area.height).toBeLessThanOrEqual(1);
		expect(areaPx(comic, wish.scale, wish.area)).toBeLessThanOrEqual(MAX_BITMAP_AREA);
		expect(
			Math.max(wish.area.width * comic.width, wish.area.height * comic.height) * wish.scale,
		).toBeLessThanOrEqual(MAX_BITMAP_SIDE);
	});

	it("never asks an image past its own pixels", () => {
		const box = { x: -800, y: -1000, width: 2000, height: 3000 };
		const [wish] = detailWishes([{ index: 0, size: comic, box }], view, 2, 1);
		expect(wish.scale).toBe(1);
	});

	it("drops the margin, then sharpness, before it breaks the caps", () => {
		const huge = { width: 1000, height: 1000 };
		const box = { x: -4000, y: -4000, width: 10_000, height: 10_000 };
		const [wish] = detailWishes([{ index: 0, size: huge, box }], { width: 2000, height: 2000 }, 2);
		expect(wish.area.width).toBeCloseTo(0.2, 3);
		expect(areaPx(huge, wish.scale, wish.area)).toBeLessThanOrEqual(MAX_BITMAP_AREA * 1.0001);
	});

	it("skips pages out of view and keeps its numbers stable across tiny moves", () => {
		const shown = (y: number) => [
			{ index: 0, size: comic, box: { x: -400, y: y - 1800, width: 1200, height: 1800 } },
			{ index: 1, size: comic, box: { x: -400, y, width: 1200, height: 1800 } },
		];
		expect(detailWishes(shown(1200), view, 2).map((wish) => wish.index)).toEqual([0]);
		expect(detailWishes(shown(-300), view, 2)).toEqual(detailWishes(shown(-300.00001), view, 2));
	});
});
