import { describe, expect, it } from "vitest";
import { refindHighlightRange } from "../highlight-refind";
import { WordIndex } from "../word-index";

const filler = (n: number, tag: string) =>
	Array.from({ length: n }, (_, i) => `${tag}${i}`).join(" ");

describe("refindHighlightRange", () => {
	it("finds the highlighted words where a revision moved them", () => {
		const book = WordIndex.build(`${filler(50, "w")} the quick brown fox ${filler(50, "v")}`);
		expect(
			refindHighlightRange(book, "the quick brown fox", 1, { startWord: 40, endWord: 40 }),
		).toEqual({ startWord: 50, endWord: 53 });
	});

	it("picks the occurrence closest to the snapped anchor", () => {
		const book = WordIndex.build(`red fox ${filler(100, "w")} red fox ${filler(10, "v")}`);
		expect(refindHighlightRange(book, "red fox", 1, { startWord: 95, endWord: 96 })).toEqual({
			startWord: 102,
			endWord: 103,
		});
	});

	it("accepts a highlight that starts and ends inside a word", () => {
		const book = WordIndex.build("alpha beta gamma delta");
		expect(refindHighlightRange(book, "pha beta gam", 1, { startWord: 0, endWord: 0 })).toEqual({
			startWord: 0,
			endWord: 2,
		});
	});

	it("finds a one-word highlight only as a whole word", () => {
		const book = WordIndex.build("within other fourteen. Four, five");
		expect(refindHighlightRange(book, "Four", 1, { startWord: 0, endWord: 0 })).toEqual({
			startWord: 3,
			endWord: 3,
		});
		expect(refindHighlightRange(book, "in", 1, { startWord: 0, endWord: 0 })).toBeNull();
		expect(refindHighlightRange(book, "the", 1, { startWord: 1, endWord: 1 })).toBeNull();
	});

	it("is null when the text is gone, too far away or unknown", () => {
		const book = WordIndex.build(`target words ${filler(3000, "w")}`);
		expect(refindHighlightRange(book, "missing words", 1, { startWord: 0, endWord: 1 })).toBeNull();
		expect(
			refindHighlightRange(book, "target words", 1, { startWord: 2900, endWord: 2901 }),
		).toBeNull();
		expect(refindHighlightRange(book, null, 1, { startWord: 0, endWord: 1 })).toBeNull();
		expect(refindHighlightRange(book, "  ", 1, { startWord: 0, endWord: 1 })).toBeNull();
	});
});
