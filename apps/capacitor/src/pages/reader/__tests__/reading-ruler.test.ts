import { describe, expect, it } from "vitest";
import { rulerBand } from "../reading-ruler";

const rect = (left: number, top: number, width = 40, height = 20) => ({
	left,
	right: left + width,
	top,
	bottom: top + height,
	height,
});
const clip = { left: 0, right: 400, top: 0, bottom: 800 };
const column = { left: 20, right: 380, top: 0, bottom: 800 };

describe("rulerBand", () => {
	// A 20px glyph box centred in a 30px line: the line starts 5px above it.
	it("covers the word's line", () => {
		expect(rulerBand([rect(10, 100)], clip, column, 30, 1)).toEqual({
			top: 95,
			height: 30,
			left: 20,
			width: 360,
		});
	});

	it("adds the next line for two", () => {
		expect(rulerBand([rect(10, 100)], clip, column, 30, 2)).toMatchObject({ top: 95, height: 60 });
	});

	it("centres the word's line for three", () => {
		expect(rulerBand([rect(10, 100)], clip, column, 30, 3)).toMatchObject({ top: 65, height: 90 });
	});

	it("uses the fragment on the current page for a word split across columns", () => {
		const offPage = rect(420, 700);
		const onPage = rect(10, 100);
		expect(rulerBand([offPage, onPage], clip, column, 30, 1)).toMatchObject({
			top: 95,
			height: 30,
		});
	});

	it("stays inside the clip at a page edge", () => {
		expect(rulerBand([rect(10, 4)], clip, column, 30, 3)).toMatchObject({ top: 0, height: 59 });
		expect(rulerBand([rect(10, 780)], clip, column, 30, 2)).toMatchObject({
			top: 775,
			height: 25,
		});
	});

	it("marks only the page column of a spread that holds the word", () => {
		const columns = { stride: 210, width: 180 };
		expect(rulerBand([rect(250, 100)], clip, clip, 30, 1, columns)).toMatchObject({
			left: 210,
			width: 180,
		});
		expect(rulerBand([rect(30, 100)], clip, clip, 30, 1, columns)).toMatchObject({
			left: 0,
			width: 180,
		});
	});

	it("is null when no fragment is on screen", () => {
		expect(rulerBand([rect(420, 100)], clip, column, 30, 1)).toBeNull();
		expect(rulerBand([], clip, column, 30, 1)).toBeNull();
	});
});
