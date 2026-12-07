// @vitest-environment node
import { describe, expect, it } from "vitest";
import { lineRectOf, type MountedSection } from "../layout";

const rect = (left: number, width: number, height: number) =>
	({ left, top: 0, width, height, right: left + width, bottom: height }) as DOMRect;

const sectionOf = (rectsByWord: DOMRect[][]) =>
	({
		index: 0,
		el: {} as HTMLElement,
		textMap: {
			section: { startWord: 0, endWord: rectsByWord.length },
			wordRange: (w: number) => ({ getClientRects: () => rectsByWord[w] }),
		},
	}) as unknown as MountedSection;

describe("lineRectOf", () => {
	it("skips the empty-width rect a word after a column-end hyphen gets in that column", () => {
		const glyphs = rect(400, 30, 20);
		const section = sectionOf([[rect(358, 0, 20), glyphs]]);
		expect(lineRectOf(section, 0)).toBe(glyphs);
	});

	it("takes the next boxed word's line for a word without a box", () => {
		const next = rect(10, 30, 20);
		const section = sectionOf([[], [rect(0, 0, 0)], [next]]);
		expect(lineRectOf(section, 0)).toBe(next);
	});
});
