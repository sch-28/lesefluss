// @vitest-environment node
import { describe, expect, it } from "vitest";
import { chunkStarts, pageCountOf, pageGeometry, tapZone } from "../page-geometry";

describe("page geometry", () => {
	it("is one column the reader's width on a phone; the next page starts a margin past the clip (LESE-372)", () => {
		const g = pageGeometry(390, 16);
		expect(g).toMatchObject({ width: 390, margin: 16, columnsPerPage: 1, columnGap: 16 });
		expect(g.columnWidth).toBe(358);
		expect(g.pageStride).toBe(358 + 16);
		expect(g.pageWidth).toBe(358);
	});

	it("caps one column at the Text width and centres it", () => {
		expect(pageGeometry(850, 16)).toMatchObject({
			width: 608,
			columnsPerPage: 1,
			columnWidth: 576,
		});
	});

	it("shows two columns with a widened margin and spine from 992 px", () => {
		const g = pageGeometry(1280, 16);
		expect(g).toMatchObject({ width: 1280, margin: 48, columnsPerPage: 2, columnGap: 64 });
		expect(g.columnWidth).toBe((1280 - 96 - 64) / 2);
		expect(g.columnStride).toBe(g.columnWidth + 64);
		expect(g.pageStride).toBe(2 * g.columnStride);
		expect(g.pageWidth).toBe(2 * g.columnWidth + 64);
	});

	it("shows three columns of at most the Text width at 2560 px", () => {
		expect(pageGeometry(2560, 16)).toMatchObject({
			width: 1952,
			columnsPerPage: 3,
			columnWidth: 576,
		});
		expect(pageGeometry(2560, 16).pageStride).toBe(3 * (576 + 64));
	});

	it("counts a partial last page but not scrollWidth's rounding", () => {
		expect(pageCountOf(0, 358)).toBe(1);
		expect(pageCountOf(358, 358)).toBe(1);
		expect(pageCountOf(359, 358)).toBe(1);
		expect(pageCountOf(360, 358)).toBe(2);
		expect(pageCountOf(3 * 358.4 + 1, 358.4)).toBe(3);
	});
});

const para = (word: number) => ({ word, isHeading: false });
const heading = (word: number) => ({ word, isHeading: true });
const gap = { word: null, isHeading: false };

describe("chunk starts", () => {
	it("keeps a short section whole", () => {
		expect(chunkStarts([para(0), gap, para(100)], 2000)).toEqual([0]);
	});

	it("cuts at the first block that reaches the target", () => {
		expect(chunkStarts([para(0), gap, para(900), gap, para(2100), gap, para(3000)], 2000)).toEqual([
			0, 4,
		]);
	});

	it("never cuts at a text node", () => {
		expect(chunkStarts([para(0), gap, para(2500)], 2000)).toEqual([0, 2]);
	});

	it("moves a cut before the heading so a heading never ends a chunk", () => {
		expect(chunkStarts([para(0), heading(1990), gap, para(2000), para(2400)], 2000)).toEqual([
			0, 1,
		]);
	});

	it("starts chunks about the target apart", () => {
		const children = Array.from({ length: 100 }, (_, i) => para(i * 100));
		expect(chunkStarts(children, 2000)).toEqual([0, 20, 40, 60, 80]);
	});
});

describe("tap zone", () => {
	it("LESE-245: the side thirds turn back and on, the middle third turns nothing", () => {
		const box = { left: 100, width: 300 };
		expect([150, 199, 201, 299, 301, 399].map((x) => tapZone(box, x))).toEqual([
			-1, -1, 0, 0, 1, 1,
		]);
	});
});
