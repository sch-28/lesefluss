import { describe, expect, it } from "vitest";
import { STRIP_AHEAD, STRIP_BEHIND, stripWindow } from "../strip-window";
import type { StripRange } from "../use-strip-range";

const range = (
	first: number,
	middle: number,
	last: number,
	more: Partial<StripRange> = {},
): StripRange => ({ first, middle, last, heading: 1, isMoving: false, ...more });
const kept = ({ visible, around }: { visible: number[]; around: number[] }) =>
	visible.length + around.length;

describe("the strip's drawn pages", () => {
	it("scrolling down, draws the pages below the screen before the one above", () => {
		expect(stripWindow(range(10, 10, 10), 100, false)).toEqual({
			visible: [10],
			around: [11, 12, 13, 14, 15, 9],
		});
	});

	it("scrolling up, draws the pages above the screen before the one below", () => {
		expect(stripWindow(range(9, 10, 10, { heading: -1 }), 100, false)).toEqual({
			visible: [10, 9],
			around: [8, 7, 6, 5, 11],
		});
	});

	it("keeps as many pages drawn whether one page fills the screen or three share it", () => {
		const most = 1 + STRIP_AHEAD + STRIP_BEHIND;
		expect(kept(stripWindow(range(10, 10, 10), 100, false))).toBe(most);
		expect(kept(stripWindow(range(10, 11, 12), 100, false))).toBe(most);
	});

	it("while the strip moves, draws only its middle page at once and the rest of the screen in line after it", () => {
		expect(stripWindow(range(10, 11, 12, { isMoving: true }), 100, false)).toEqual({
			visible: [11],
			around: [12, 10, 13, 14, 15, 9],
			maxDraws: 1,
		});
	});

	it("zoomed, keeps every page on screen and one more either side", () => {
		expect(stripWindow(range(2, 5, 6), 100, true)).toEqual({
			visible: [5, 6, 4, 3, 2],
			around: [7, 1],
		});
	});

	it("stops at the book's ends", () => {
		expect(stripWindow(range(98, 99, 99), 100, false)).toEqual({ visible: [99, 98], around: [97] });
		expect(stripWindow(range(0, 0, 1, { heading: -1 }), 100, false)).toEqual({
			visible: [0, 1],
			around: [2],
		});
	});
});
