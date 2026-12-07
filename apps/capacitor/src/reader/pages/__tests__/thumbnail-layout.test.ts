// @vitest-environment node
import { describe, expect, it } from "vitest";
import { pagesInView, scrollTopFor, thumbnailLayout } from "../thumbnail-layout";

describe("thumbnail layout", () => {
	it("fits three across a phone and more on a wide panel", () => {
		expect(thumbnailLayout(358, 500, Math.SQRT2).cols).toBe(3);
		expect(thumbnailLayout(416, 500, Math.SQRT2).cols).toBe(3);
		expect(thumbnailLayout(800, 500, Math.SQRT2).cols).toBe(7);
		expect(thumbnailLayout(0, 500, Math.SQRT2).cols).toBe(2);
	});

	it("gives a 500-page book one row per three pages", () => {
		const layout = thumbnailLayout(358, 500, 1.5);
		expect(layout.totalPx).toBeCloseTo(Math.ceil(500 / 3) * layout.rowPx);
		expect(layout.boxPx).toBeCloseTo(layout.cellPx * 1.5);
	});

	it("falls back to a paper shape for a broken aspect", () => {
		const layout = thumbnailLayout(358, 10, Number.NaN);
		expect(layout.boxPx).toBeCloseTo(layout.cellPx * Math.SQRT2);
	});

	it("lists only the rows on screen and one past each side", () => {
		const layout = thumbnailLayout(358, 500, 1.5);
		const { visible, around } = pagesInView(layout, layout.rowPx * 10, layout.rowPx * 2);
		expect(visible).toEqual([30, 31, 32, 33, 34, 35, 36, 37, 38]);
		expect(around).toEqual([27, 28, 29, 39, 40, 41]);
	});

	it("stops at the last page", () => {
		const layout = thumbnailLayout(358, 500, 1.5);
		const { visible, around } = pagesInView(layout, layout.totalPx, layout.rowPx * 2);
		expect(Math.max(...visible, ...around)).toBe(499);
		expect(visible).toContain(499);
	});

	it("centres the current page's row, within the scroll range", () => {
		const layout = thumbnailLayout(358, 500, 1.5);
		const view = layout.rowPx * 4;
		const top = scrollTopFor(layout, 300, view);
		expect(pagesInView(layout, top, view).visible).toContain(300);
		expect(scrollTopFor(layout, 0, view)).toBe(0);
		expect(scrollTopFor(layout, 499, view)).toBeCloseTo(layout.totalPx - view);
	});
});
