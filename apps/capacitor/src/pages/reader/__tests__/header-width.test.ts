import { describe, expect, it } from "vitest";
import { readerColumnWidthPx } from "../column-width";
import { headerRowWidthPx, readerHeaderFold } from "../header-width";

type Row = Parameters<typeof readerHeaderFold>[0];
const ALL = 7;
const fold = (widthPx: number, row: Partial<Row> = {}) =>
	readerHeaderFold({
		widthPx,
		remPx: 16,
		count: ALL,
		essential: 2,
		hasArrows: false,
		extraIcons: 0,
		...row,
	});
const shown = (widthPx: number, row?: Partial<Row>) => fold(widthPx, row).shown;

describe("readerHeaderFold (LESE-440.3)", () => {
	it.each([
		[320, 2],
		[360, 3],
		[390, 3],
		[412, 4],
		[448, 4],
		[600, ALL],
		[1200, ALL],
	])("a %ipx row at normal text holds %i icons beside the title", (widthPx, icons) => {
		expect(fold(widthPx)).toEqual({
			shown: icons,
			isTitleHidden: false,
			hasArrows: false,
			hasExtras: true,
		});
	});

	it("counts in rem, so 150% text folds a 600px row like a 400px one", () => {
		expect(shown(600, { remPx: 24 })).toBe(shown(400));
	});

	it.each([
		[360, 16, { shown: 2, isTitleHidden: true, hasArrows: true }],
		[390, 16, { shown: 2, isTitleHidden: true, hasArrows: true }],
		[448, 16, { shown: 2, isTitleHidden: false, hasArrows: true }],
		[600, 16, { shown: 6, isTitleHidden: false, hasArrows: true }],
		[360, 24, { shown: 2, isTitleHidden: true, hasArrows: false }],
		[390, 32, { shown: 2, isTitleHidden: true, hasArrows: false }],
		[360, 32, { shown: 1, isTitleHidden: true, hasArrows: false }],
	])("a serial at %ipx with %ipx text drops the title, then the arrows, then RSVP", (widthPx, remPx, expected) => {
		expect(fold(widthPx, { remPx, hasArrows: true })).toMatchObject(expected);
	});

	it("gives Leave fullscreen its place", () => {
		expect(fold(360, { extraIcons: 1 })).toEqual({
			shown: 2,
			isTitleHidden: false,
			hasArrows: false,
			hasExtras: true,
		});
		expect(shown(600, { extraIcons: 1 })).toBe(ALL);
	});

	it("folds Leave fullscreen before RSVP, and never the first action", () => {
		const row = { remPx: 32, extraIcons: 1 };
		expect(fold(360, row)).toMatchObject({ shown: 1, hasExtras: false });
		expect(fold(390, row)).toMatchObject({ shown: 2, hasExtras: false });
		expect(fold(480, row)).toMatchObject({ shown: 2, hasExtras: true });
	});

	it.each([
		[320, 16, { shown: 2, isTitleHidden: true }],
		[360, 16, { shown: 2, isTitleHidden: false }],
		[448, 16, { shown: 3, isTitleHidden: false }],
		[600, 16, { shown: ALL - 1, isTitleHidden: false }],
		[360, 24, { shown: 2, isTitleHidden: true }],
		[320, 24, { shown: 1, isTitleHidden: true }],
	])("a pinned icon at %ipx with %ipx text takes one more place (LESE-440.4)", (widthPx, remPx, expected) => {
		expect(fold(widthPx, { remPx, count: ALL - 1, hasPinned: true })).toMatchObject(expected);
	});

	it("a pinned icon that had its place takes no other icon away", () => {
		for (let widthPx = 320; widthPx <= 1000; widthPx += 1) {
			const off = shown(widthPx);
			const on = shown(widthPx, { count: ALL - 1, hasPinned: true });
			expect(on, `${widthPx}`).toBe(Math.max(off - 1, 2));
		}
	});

	it("never holds more icons than fit, nor fewer in a wider row", () => {
		for (const remPx of [12, 16, 22, 24, 32]) {
			for (const hasArrows of [false, true]) {
				for (const essential of [2, 3]) {
					for (const [extraIcons, pinned] of [
						[0, 0],
						[1, 0],
						[0, 1],
						[1, 1],
					]) {
						let last = 0;
						for (let widthPx = 320; widthPx <= 1000; widthPx += 1) {
							const row = fold(widthPx, {
								remPx,
								hasArrows,
								essential,
								extraIcons,
								hasPinned: pinned > 0,
							});
							// Padding and Back, ⋯ with their gaps, then one gap more for each further part.
							const icons =
								2 + pinned + (row.hasExtras ? extraIcons : 0) + row.shown + (row.hasArrows ? 2 : 0);
							const titleRem = row.isTitleHidden ? 0 : 7.5;
							const usedRem = 0.5 + icons * 2.75 + icons * 0.125 + titleRem;
							// Aa and the pinned icon alone may be wider than the row: they shrink (action-button.tsx).
							if (pinned === 0 || row.shown > 1)
								expect(usedRem * remPx, `${widthPx}/${remPx}`).toBeLessThanOrEqual(widthPx);
							expect(row.shown, `${widthPx}/${remPx}`).toBeGreaterThanOrEqual(Math.max(1, last));
							last = row.shown;
						}
					}
				}
			}
		}
	});

	it("shows everything until the row is measured", () => {
		expect(fold(0, { hasArrows: true })).toEqual({
			shown: ALL,
			isTitleHidden: false,
			hasArrows: true,
			hasExtras: true,
		});
	});
});

describe("headerRowWidthPx", () => {
	it("caps the row to the text column, and measures the full header where there is none", () => {
		const column = readerColumnWidthPx(12, 8);
		expect(headerRowWidthPx(1920, column)).toBe(column);
		expect(headerRowWidthPx(1920, null)).toBe(1920);
	});
});
