import { describe, expect, it } from "vitest";
import { focalWordFit } from "../focal-font";
import { linkedWordParts, urlBreakParts } from "../linked-word";

describe("linkedWordParts (LESE-382)", () => {
	it.each([
		["https://a.org/x,", ["", "https://a.org/x", ","]],
		["(https://a.org/x).", ["(", "https://a.org/x", ")."]],
		["https://a.org/x", ["", "https://a.org/x", ""]],
		["documentation", ["", "documentation", ""]],
		["...", ["", "...", ""]],
	])("cuts %s", (word, parts) => {
		expect(linkedWordParts(word)).toEqual(parts);
	});
});

describe("focalWordFit (LESE-382)", () => {
	const cqw = (length: number, orp: number, xOffset: number) =>
		Number(/([\d.]+)cqw/.exec(focalWordFit(length, orp, xOffset).fontSize)?.[1]);

	it("lets a short word keep its size and shrinks a longer one to fit the shorter side of the focal letter", () => {
		expect(cqw(5, 1, 50)).toBeGreaterThan(20);
		expect(focalWordFit(20, 5, 50).wraps).toBe(false);
		// Courier New advances 0.6em; the word's right part must fit the column's right half.
		expect(cqw(20, 5, 50) * 0.6 * (20 - 5 - 0.5)).toBeLessThanOrEqual(50);
	});

	it("leaves less room on the side the focal offset moves toward", () => {
		expect(cqw(20, 5, 70)).toBeLessThan(cqw(20, 5, 50));
	});

	it("wraps a word that would shrink below a readable size, at that size", () => {
		expect(focalWordFit(60, 4, 50)).toEqual({ fontSize: "min(1em, 4.00cqw)", wraps: true });
	});
});

describe("urlBreakParts (LESE-383)", () => {
	it("cuts a URL after each run of separators and keeps every character", () => {
		const url = "https://example.org/a/very-long?x=1&y=2#top";
		expect(urlBreakParts(url)).toEqual([
			"https://",
			"example.",
			"org/",
			"a/",
			"very-long?",
			"x=",
			"1&",
			"y=",
			"2#",
			"top",
		]);
	});

	it("leaves a word without separators whole", () => {
		expect(urlBreakParts("documentation")).toEqual(["documentation"]);
	});
});
