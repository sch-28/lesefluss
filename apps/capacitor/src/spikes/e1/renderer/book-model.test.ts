import { WordIndex } from "@lesefluss/core";
import { describe, expect, it } from "vitest";
import { buildBookModel, sectionOfWord, wordAtChar, wordAtOrAfterChar } from "./book-model";

const para = (n: number, tag: string) =>
	Array.from({ length: n }, (_, i) => `${tag}${i}`).join(" ");

describe("book model", () => {
	it("splits at chapters and every word belongs to exactly one section", () => {
		const content = ["# One", para(30, "a"), "# Two", para(30, "b"), para(30, "c")].join("\n\n");
		const two = content.indexOf("# Two");
		const model = buildBookModel(content, [0, two], 1000);
		expect(model.sections.map((s) => [s.startWord, s.endWord])).toEqual([
			[0, 31],
			[31, 92],
		]);
		expect(model.sections[1].blocks[0].headingLevel).toBe(1);
		expect(
			content.slice(model.sections[1].blocks[0].startChar, model.sections[1].blocks[0].endChar),
		).toBe("Two");
	});

	it("cuts long chapters at block boundaries and keeps an oversized block whole", () => {
		const content = [para(40, "a"), para(40, "b"), para(200, "c"), para(5, "d")].join("\n\n");
		const model = buildBookModel(content, [0], 50);
		expect(model.sections.map((s) => [s.startWord, s.endWord])).toEqual([
			[0, 80],
			[80, 280],
			[280, 285],
		]);
		const covered = model.sections.reduce((n, s) => n + s.endWord - s.startWord, 0);
		expect(covered).toBe(model.wordCount);
	});

	it("maps characters to words like the word index", () => {
		const content = "Héllo wörld 😀 again\n\nnext";
		const index = WordIndex.build(content);
		const model = buildBookModel(content, [0], 1000, index);
		for (let w = 0; w < index.wordCount; w++) {
			expect(wordAtChar(model.wordChars, index.charOf(w))).toBe(w);
			expect(wordAtChar(model.wordChars, index.charOf(w) + 1)).toBe(w);
			expect(wordAtOrAfterChar(model.wordChars, index.charOf(w))).toBe(w);
		}
		expect(wordAtOrAfterChar(model.wordChars, content.length + 5)).toBe(index.wordCount);
	});

	it("finds the section of any word", () => {
		const content = [para(10, "a"), para(10, "b"), para(10, "c")].join("\n\n");
		const model = buildBookModel(content, [0], 10);
		expect(sectionOfWord(model, 0).index).toBe(0);
		expect(sectionOfWord(model, 15).index).toBe(1);
		expect(sectionOfWord(model, 29).index).toBe(2);
	});

	it("an empty book still has one empty section", () => {
		const model = buildBookModel("", [], 10);
		expect(model.sections).toEqual([{ index: 0, startWord: 0, endWord: 0, blocks: [] }]);
		expect(wordAtChar(model.wordChars, 0)).toBe(-1);
	});
});
