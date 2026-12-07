// @vitest-environment node
import { describe, expect, it } from "vitest";
import { bitmapScale, fitPage, MAX_BITMAP_AREA, MAX_BITMAP_SIDE } from "../layout/fit";
import { nearestFirst } from "../layout/plan";
import { pageLabel } from "../page-label";
import { gestureOf, pageZone } from "../page-zones";

const letter = { width: 612, height: 792 };

describe("page layout helpers", () => {
	it("fits a page whole into its box", () => {
		expect(fitPage(letter, { width: 306, height: 2000 })).toEqual({
			width: 306,
			height: 396,
			scale: 0.5,
		});
		expect(fitPage(letter, { width: 2000, height: 396 }).scale).toBe(0.5);
	});

	it("draws at the screen's density up to 2 and within the bitmap caps", () => {
		expect(bitmapScale(letter, 0.5, 1)).toBe(0.5);
		expect(bitmapScale(letter, 0.5, 3)).toBe(1);
		expect(bitmapScale(letter, 0.5, Number.NaN)).toBe(0.5);
		const big = bitmapScale(letter, 3, 2);
		expect(letter.width * big * letter.height * big).toBeLessThanOrEqual(MAX_BITMAP_AREA + 1);
		const tall = { width: 100, height: 10_000 };
		expect(tall.height * bitmapScale(tall, 1, 2)).toBeLessThanOrEqual(MAX_BITMAP_SIDE + 1e-6);
	});

	it("plans the pages nearest the current one first", () => {
		expect(nearestFirst(5, 10, 2)).toEqual([5, 6, 4, 7, 3]);
		expect(nearestFirst(0, 10, 1)).toEqual([0, 1]);
		expect(nearestFirst(9, 10, 1)).toEqual([9, 8]);
	});

	it("names a page for screen readers", () => {
		expect(pageLabel(2, 200)).toBe("Page 3 of 200");
	});

	it("splits a tap into thirds and tells a swipe from a scroll", () => {
		const rect = { left: 0, width: 300 };
		expect(pageZone(rect, 10)).toBe(-1);
		expect(pageZone(rect, 150)).toBe(0);
		expect(pageZone(rect, 290)).toBe(1);
		expect(gestureOf(rect, { x: 150, y: 100 }, { x: 153, y: 102 })).toEqual({
			kind: "tap",
			zone: 0,
		});
		expect(gestureOf(rect, { x: 250, y: 100 }, { x: 100, y: 110 })).toEqual({
			kind: "swipe",
			direction: 1,
		});
		expect(gestureOf(rect, { x: 100, y: 100 }, { x: 250, y: 90 })).toEqual({
			kind: "swipe",
			direction: -1,
		});
		expect(gestureOf(rect, { x: 100, y: 100 }, { x: 130, y: 300 })).toBeNull();
	});
});
