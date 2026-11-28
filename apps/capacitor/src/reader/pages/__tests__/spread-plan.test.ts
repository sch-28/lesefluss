// @vitest-environment node
import { isFinishedPosition, POSITIONS_PER_PAGE } from "@lesefluss/core";
import { describe, expect, it } from "vitest";
import {
	hasRoomForTwo,
	isWideSize,
	planSpreads,
	type SpreadInput,
	spreadPlan,
	spreadSize,
} from "../layout/spread-plan";

const plan = (input: Partial<SpreadInput> & { pageCount: number }) =>
	planSpreads({
		coverAlone: true,
		offset: false,
		direction: "ltr",
		isWide: () => false,
		...input,
	});

describe("planSpreads", () => {
	it("puts the cover alone and pairs the rest from the second page", () => {
		expect(plan({ pageCount: 6 })).toEqual([[0], [1, 2], [3, 4], [5]]);
	});

	it("pairs from the first page with Cover on its own off", () => {
		expect(plan({ pageCount: 5, coverAlone: false })).toEqual([[0, 1], [2, 3], [4]]);
	});

	it("Offset puts the first page after the cover alone, shifting every pair by one", () => {
		expect(plan({ pageCount: 6, offset: true })).toEqual([[0], [1], [2, 3], [4, 5]]);
		expect(plan({ pageCount: 4, coverAlone: false, offset: true })).toEqual([[0], [1, 2], [3]]);
	});

	it("Offset with a cover named elsewhere shifts only the pages after it", () => {
		expect(plan({ pageCount: 7, coverIndex: 2, offset: true })).toEqual([
			[0, 1],
			[2],
			[3],
			[4, 5],
			[6],
		]);
	});

	it("a cover the file names elsewhere stands alone there", () => {
		expect(plan({ pageCount: 5, coverIndex: 2 })).toEqual([[0, 1], [2], [3, 4]]);
	});

	it("a wide page stands alone and the next page starts a new pair", () => {
		expect(plan({ pageCount: 7, isWide: (page) => page === 2 })).toEqual([
			[0],
			[1],
			[2],
			[3, 4],
			[5, 6],
		]);
	});

	it("keeps an EPUB's left and right hints, and a centred page alone", () => {
		const hints = [null, "right", "left", "right", "center", "left", "right"] as const;
		expect(plan({ pageCount: 3, coverAlone: false, hints: ["right", "left"] })).toEqual([
			[0],
			[1, 2],
		]);
		expect(plan({ pageCount: 7, coverAlone: false, hints })).toEqual([[0, 1], [2, 3], [4], [5, 6]]);
	});

	it("reads the hints mirrored right to left: the first page of a pair sits on the right", () => {
		const hints = ["right", "left", "left", "right"] as const;
		expect(plan({ pageCount: 4, coverAlone: false, direction: "rtl", hints })).toEqual([
			[0, 1],
			[2],
			[3],
		]);
	});

	it("pairs the same pages either way: only the screen order differs", () => {
		expect(plan({ pageCount: 6, direction: "rtl" })).toEqual(plan({ pageCount: 6 }));
	});

	it("covers every page once, in order, whatever the options", () => {
		for (const coverAlone of [true, false])
			for (const offset of [true, false])
				for (const pageCount of [1, 2, 3, 8, 9]) {
					const pages = plan({
						pageCount,
						coverAlone,
						offset,
						isWide: (page) => page % 5 === 3,
					}).flat();
					expect(pages).toEqual(Array.from({ length: pageCount }, (_, i) => i));
				}
	});
});

describe("spreadPlan", () => {
	const spreads = spreadPlan([[0], [1, 2], [3, 4], [5, 6]]);

	it("finds each page's spread", () => {
		expect(spreads.spreadOf(2)).toEqual([1, 2]);
		expect(spreads.spreadOf(0)).toEqual([0]);
	});

	it("stores a spread's first page in reading order, the last spread its last page", () => {
		expect(spreads.storedPage([1, 2])).toBe(1);
		expect(spreads.storedPage([5, 6])).toBe(6);
	});

	it("a turn lands on the stored page of the next or previous spread", () => {
		expect(spreads.step(0, 1)).toBe(1);
		expect(spreads.step(2, 1)).toBe(3);
		expect(spreads.step(4, 1)).toBe(6);
		expect(spreads.step(6, -1)).toBe(3);
		expect(spreads.step(2, -1)).toBe(0);
	});

	it("a turn past either end stays, and forward on the last spread reaches its last page", () => {
		expect(spreads.step(0, -1)).toBe(0);
		expect(spreads.step(6, 1)).toBe(6);
		expect(spreads.step(5, 1)).toBe(6);
	});

	it("turning onto the last spread finishes the book under the last-page rule", () => {
		const count = 7 * POSITIONS_PER_PAGE;
		expect(isFinishedPosition(spreads.step(4, 1) * POSITIONS_PER_PAGE, count, "page")).toBe(true);
		expect(isFinishedPosition(spreads.step(2, 1) * POSITIONS_PER_PAGE, count, "page")).toBe(false);
	});
});

describe("hasRoomForTwo", () => {
	it("a phone in landscape and a 1280 px window show two, a phone upright one (AC-5)", () => {
		expect(hasRoomForTwo({ width: 915, height: 360 })).toBe(true);
		expect(hasRoomForTwo({ width: 1280, height: 720 })).toBe(true);
		expect(hasRoomForTwo({ width: 412, height: 860 })).toBe(false);
	});

	it("needs 300 px for each page", () => {
		expect(hasRoomForTwo({ width: 600, height: 300 })).toBe(true);
		expect(hasRoomForTwo({ width: 599, height: 1200 })).toBe(false);
	});
});

describe("spread sizes", () => {
	it("scales both pages to one height, side by side", () => {
		const { size, parts } = spreadSize([
			{ width: 100, height: 150 },
			{ width: 200, height: 300 },
		]);
		expect(size).toEqual({ width: 400, height: 300 });
		expect(parts.map((part) => part.x)).toEqual([0, 200]);
	});

	it("a page wider than tall by a fifth counts as a spread already", () => {
		expect(isWideSize({ width: 1300, height: 1000 })).toBe(true);
		expect(isWideSize({ width: 1100, height: 1000 })).toBe(false);
	});
});
