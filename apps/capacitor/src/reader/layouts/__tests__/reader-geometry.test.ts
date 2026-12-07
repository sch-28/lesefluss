// @vitest-environment node
import { READER_COLUMNS, READER_TEXT_WIDTHS, SYNCED_SETTING_KEYS } from "@lesefluss/core";
import { describe, expect, it } from "vitest";
import { readerColumnWidthPx } from "@/pages/reader/column-width";
import { pageGeometry } from "../page-geometry";
import { type ReaderGeometryInput, readerGeometry, scrollColumnPx } from "../reader-geometry";

const at = (windowPx: number, over: Partial<ReaderGeometryInput> = {}) =>
	readerGeometry({
		windowPx,
		fontPx: 16,
		marginPx: 20,
		columns: "auto",
		textWidth: "medium",
		layout: "page",
		...over,
	});

const shape = (windowPx: number, over: Partial<ReaderGeometryInput> = {}) => {
	const g = at(windowPx, over);
	return [g.columns, g.columnWidth];
};

describe("readerGeometry, page layout with Auto and Medium", () => {
	it.each([
		[390, 1, 350],
		[820, 1, 576],
		[844, 1, 576],
		[1180, 2, 510],
		[1280, 2, 560],
		[1920, 3, 565],
		[2560, 3, 576],
	])("%i px shows %i × %i px", (windowPx, columns, width) => {
		expect(shape(windowPx)).toEqual([columns, width]);
	});

	it("centres a block of the columns and their gutters inside the margins", () => {
		expect(at(1280)).toMatchObject({ gap: 64, margin: 48, blockWidth: 1184 });
		const g = at(2560);
		expect(g.blockWidth).toBe(3 * 576 + 2 * 64);
		expect(g.blockWidth + 2 * g.margin).toBeLessThanOrEqual(2560);
	});

	it("adds a second column from 992 px and a third from 1472 px", () => {
		expect(at(991).columns).toBe(1);
		expect(at(992).columns).toBe(2);
		expect(at(1471).columns).toBe(2);
		expect(at(1472).columns).toBe(3);
	});

	it("scales the thresholds with the text size", () => {
		expect(at(1280, { fontPx: 24 }).columns).toBe(1);
		expect(at(1920, { fontPx: 24 }).columns).toBe(2);
	});

	it("Wide gives 3 × 704 at 2560, Full is uncapped", () => {
		expect(shape(2560, { textWidth: "wide" })).toEqual([3, 704]);
		expect(shape(2560, { textWidth: "full" })).toEqual([3, Math.floor((2560 - 96 - 128) / 3)]);
		expect(shape(820, { textWidth: "full" })).toEqual([1, 780]);
	});

	it("a fixed count gives up columns that would be too narrow, and takes them back", () => {
		expect(at(1100, { columns: "3" }).columns).toBe(2);
		expect(at(1920, { columns: "3" }).columns).toBe(3);
		expect(at(2560, { columns: "1" })).toMatchObject({ columns: 1, columnWidth: 576, gap: 0 });
		expect(at(1280, { columns: "2" }).columns).toBe(2);
	});
});

describe("readerGeometry, scroll layout", () => {
	it("is one centred column as wide as Text width allows", () => {
		for (const w of [820, 1280, 1920, 2560])
			expect(shape(w, { layout: "scroll", columns: "3" })).toEqual([1, 576]);
		expect(scrollColumnPx(1280, 16, 20, "medium")).toBe(616);
	});
});

describe("the phone guard", () => {
	it.each([390, 599])("%i px is today's layout for every setting", (windowPx) => {
		for (const columns of READER_COLUMNS)
			for (const textWidth of READER_TEXT_WIDTHS) {
				expect(pageGeometry(windowPx, 20, { fontPx: 16, columns, textWidth })).toMatchObject({
					width: windowPx,
					margin: 20,
					columnsPerPage: 1,
					columnGap: 20,
					columnWidth: windowPx - 40,
					pageStride: windowPx - 20,
				});
				expect(scrollColumnPx(windowPx, 16, 20, textWidth)).toBe(readerColumnWidthPx(16, 20));
			}
	});
});

describe("the settings", () => {
	it("are device-local, never synced", () => {
		const synced: readonly string[] = SYNCED_SETTING_KEYS;
		expect(synced).not.toContain("readerColumns");
		expect(synced).not.toContain("readerTextWidth");
	});
});
