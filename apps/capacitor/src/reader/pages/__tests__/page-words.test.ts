// @vitest-environment node
import { describe, expect, it } from "vitest";
import { wordsOf } from "@/services/page-maps/build";
import type { PageLine } from "../page-content";
import { align, pageWordsOf, textOfWords } from "../page-words";

/** A line of glyph runs one fortieth of the page wide per character, from the left edge. */
function lineOf(top: number, ...runs: string[]): PageLine {
	let x = 0;
	return {
		top,
		bottom: top + 0.02,
		text: runs.join("").replace(/\s+/g, " ").trim(),
		runs: runs.map((text) => {
			const rect = { x, y: top, width: text.length / 40, height: 0.02 };
			x += rect.width;
			return { text, rect };
		}),
	};
}

describe("a page's words", () => {
	it("split the line's runs at spaces, each word's box its characters' share of its run", () => {
		const words = pageWordsOf([lineOf(0.1, "Every val", "ue starts")], 2);
		expect(words.map((w) => w.text)).toEqual(["Every", "value", "starts"]);
		const [value] = words[1].rects;
		expect(value.x).toBeCloseTo(6 / 40);
		expect(value.width).toBeCloseTo(5 / 40);
		expect(value.y).toBe(0.1);
	});

	it("join a word hyphenated across a line break as the import does, a box on each line", () => {
		const words = pageWordsOf([lineOf(0.1, "a long sen-"), lineOf(0.2, "tence ends")], 2);
		expect(words.map((w) => w.text)).toEqual(["a", "long", "sentence", "ends"]);
		expect(words[2].rects.map((rect) => rect.y)).toEqual([0.1, 0.2]);
		expect(textOfWords(words, 1, 3)).toBe("long sentence ends");
	});

	it("keep a hyphen before a capital, as the import keeps it", () => {
		const words = pageWordsOf([lineOf(0.1, "the Anglo-"), lineOf(0.2, "Saxon king")], 2);
		expect(words.map((w) => w.text)).toEqual(["the", "Anglo-", "Saxon", "king"]);
	});

	it("count the book's words as the import does, for the saved word's mark", () => {
		const text = "a long sen-\ntence — ends, don't (sic) 1984 co-op";
		const lines = text.split("\n").map((line, i) => lineOf(i / 10, line));
		const words = pageWordsOf(lines, 2);
		const counted = wordsOf("a long sentence — ends, don't (sic) 1984 co-op", 2).length;
		expect(words.at(-1)?.nth.end).toBe(counted);
		for (const [i, word] of words.entries())
			expect(word.nth.start).toBe(words[i - 1]?.nth.end ?? 0);
		expect(words[2]).toMatchObject({ text: "sentence", nth: { start: 2, end: 3 } });
	});

	it("fall back to the line's box where the file gives no runs", () => {
		const [word] = pageWordsOf([{ top: 0.2, bottom: 0.25, text: "one" }], 2);
		expect(word.rects).toEqual([{ x: 0, y: 0.2, width: 1, height: expect.closeTo(0.05) }]);
	});

	it("link each to its book word, a running header and page number to none", () => {
		const lines = [lineOf(0.05, "CHAPTER ONE 12"), lineOf(0.1, "“Well,” she said, it’s fine.")];
		const book = { start: 500, words: ["“Well,”", "she", "said,", "it's", "fine."] };
		const words = pageWordsOf(lines, 2, book);
		expect(words.map((w) => w.book)).toEqual([null, null, null, 500, 501, 502, 503, 504]);
	});

	it("link none on an unlinked page, whose text still copies", () => {
		const words = pageWordsOf([lineOf(0.1, "plain words")], 2, null);
		expect(words.map((w) => w.book)).toEqual([null, null]);
		expect(textOfWords(words, 0, 1)).toBe("plain words");
	});

	it("are none on a page without text", () => {
		expect(pageWordsOf([], 2)).toEqual([]);
	});
});

describe("aligning a page's words with the book's", () => {
	it("keeps both orders and skips words only one side has", () => {
		expect(align(["x", "a", "b", "y", "c"], ["a", "b", "c", "d"])).toEqual([null, 0, 1, null, 2]);
	});

	it("matches near runs on a page too long to align whole", () => {
		const page = Array.from({ length: 2000 }, (_, i) => `w${i}`);
		const book = ["w0", ...page.slice(2)];
		const linked = align(page, book.concat(Array(1000).fill("pad")));
		expect(linked[0]).toBe(0);
		expect(linked[1]).toBeNull();
		expect(linked[1999]).toBe(1998);
	});
});
