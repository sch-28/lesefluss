import { describe, expect, it } from "vitest";
import { pageLabel, pageShortLabel, spreadLabel, spreadShortLabel } from "../../pages/page-label";
import { pageZoomKey } from "../../pages/page-zoom-store";
import { pageAtFraction, pagePercent, pageSliderTarget, parsePageNumber } from "../page-slider";

describe("the page slider", () => {
	it("names a spread's two pages, one-based", () => {
		expect(spreadShortLabel(1, 2, 40)).toBe("2–3 / 40");
		expect(spreadLabel(1, 2, 40)).toBe("Pages 2 and 3 of 40");
	});

	it("steps one page per arrow, a tenth on Page Up and Down, and stops at the ends", () => {
		expect(pageSliderTarget("ArrowRight", 4, 200)).toBe(5);
		expect(pageSliderTarget("ArrowUp", 4, 200)).toBe(5);
		expect(pageSliderTarget("ArrowLeft", 4, 200)).toBe(3);
		expect(pageSliderTarget("ArrowLeft", 0, 200)).toBe(0);
		expect(pageSliderTarget("ArrowRight", 199, 200)).toBe(199);
		expect(pageSliderTarget("PageDown", 4, 200)).toBe(24);
		expect(pageSliderTarget("PageUp", 2, 3)).toBe(1);
		expect(pageSliderTarget("PageUp", 30, 200)).toBe(10);
		expect(pageSliderTarget("Home", 40, 200)).toBe(0);
		expect(pageSliderTarget("End", 4, 200)).toBe(199);
		expect(pageSliderTarget("a", 4, 200)).toBeNull();
	});

	it("right to left, fills from the right, so Left goes on and Right goes back", () => {
		expect(pageSliderTarget("ArrowLeft", 4, 200, true)).toBe(5);
		expect(pageSliderTarget("ArrowRight", 4, 200, true)).toBe(3);
		expect(pageSliderTarget("ArrowRight", 0, 200, true)).toBe(0);
		expect(pageSliderTarget("PageDown", 4, 200, true)).toBe(24);
		expect(pageSliderTarget("Home", 40, 200, true)).toBe(0);
		expect(pageSliderTarget("End", 4, 200, true)).toBe(199);
	});

	it("maps a point on the track to its page, and a page to its fill", () => {
		expect(pageAtFraction(0, 5)).toBe(0);
		expect(pageAtFraction(0.66, 5)).toBe(3);
		expect(pageAtFraction(1, 5)).toBe(4);
		expect(pageAtFraction(-0.2, 5)).toBe(0);
		expect(pagePercent(4, 5)).toBe(100);
		expect(pagePercent(0, 4)).toBe(25);
	});

	it("spells a page one way everywhere", () => {
		expect(pageShortLabel(11, 200)).toBe("12 / 200");
		expect(pageLabel(11, 200)).toBe("Page 12 of 200");
	});
});

describe("a typed page number", () => {
	it("is a page index inside the book, nothing while empty, else names the pages there are", () => {
		expect(parsePageNumber(" 12 ", 200)).toEqual({ page: 11 });
		expect(parsePageNumber("", 200)).toBeNull();
		for (const typed of ["0", "201", "1.5", "-3", "abc"])
			expect(parsePageNumber(typed, 200)).toEqual({ error: "This book has pages 1 to 200" });
		expect(parsePageNumber("2", 1)).toEqual({ error: "This book has only page 1" });
	});
});

describe("the page's zoom keys", () => {
	const key = (init: KeyboardEventInit, target?: Element) => {
		const event = new KeyboardEvent("keydown", init);
		if (target) Object.defineProperty(event, "target", { value: target });
		return pageZoomKey(event);
	};

	it("are Ctrl or Cmd with plus, minus and 0", () => {
		expect(key({ key: "=", ctrlKey: true })).toBe("in");
		expect(key({ key: "+", metaKey: true })).toBe("in");
		expect(key({ key: "-", ctrlKey: true })).toBe("out");
		expect(key({ key: "0", metaKey: true })).toBe("reset");
	});

	it("leave other keys, Alt chords and typing alone", () => {
		expect(key({ key: "=" })).toBeNull();
		expect(key({ key: "=", ctrlKey: true, altKey: true })).toBeNull();
		expect(key({ key: "1", ctrlKey: true })).toBeNull();
		expect(key({ key: "=", ctrlKey: true }, document.createElement("input"))).toBeNull();
	});
});

describe("the page slider's arrows in Double", () => {
	it("LESE-306: move past the shown spread, either way and right to left, not one page", () => {
		expect(pageSliderTarget("ArrowRight", 3, 10, false, [3, 4])).toBe(5);
		expect(pageSliderTarget("ArrowUp", 4, 10, false, [3, 4])).toBe(5);
		expect(pageSliderTarget("ArrowLeft", 4, 10, false, [3, 4])).toBe(2);
		expect(pageSliderTarget("ArrowLeft", 3, 10, true, [3, 4])).toBe(5);
		expect(pageSliderTarget("ArrowRight", 0, 10, false, [0])).toBe(1);
		expect(pageSliderTarget("ArrowRight", 8, 10, false, [8, 9])).toBe(9);
		expect(pageSliderTarget("ArrowLeft", 0, 10, false, [0])).toBe(0);
		expect(pageSliderTarget("PageDown", 3, 10, false, [3, 4])).toBe(4);
	});
});
