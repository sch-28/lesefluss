// @vitest-environment node
import { describe, expect, it } from "vitest";
import { wordsOf } from "@/services/page-maps/build";
import type { PageLine } from "../page-content";
import { pageWordsOf, textOfWords } from "../page-words";
import { align } from "../word-align";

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

	it("end a word where a gap parts two runs, each word boxed in its own column (LESE-414.2)", () => {
		const left = { text: "Hamburg", rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.02 } };
		const right = {
			text: "Der",
			rect: { x: 0.55, y: 0.1, width: 0.1, height: 0.02 },
			spaced: true as const,
		};
		const words = pageWordsOf(
			[{ top: 0.1, bottom: 0.12, text: "Hamburg Der", runs: [left, right] }],
			2,
		);
		expect(words.map((w) => w.text)).toEqual(["Hamburg", "Der"]);
		expect(words[0].rects[0].x + words[0].rects[0].width).toBeCloseTo(0.3);
		expect(words[1].rects[0].x).toBeCloseTo(0.55);
	});

	it("place each word by its characters' advances where the font's widths are known (LESE-413.8 ac-1)", () => {
		const run = {
			text: "Wim ill",
			rect: { x: 0.1, y: 0.1, width: 0.3, height: 0.02 },
			advances: [4, 1, 3, 1, 1, 1, 1],
		};
		const [wim, ill] = pageWordsOf([{ top: 0.1, bottom: 0.12, text: run.text, runs: [run] }], 2);
		expect(wim.rects[0].x).toBeCloseTo(0.1);
		expect(wim.rects[0].width).toBeCloseTo(0.3 * (8 / 12));
		expect(ill.rects[0].x).toBeCloseTo(0.1 + 0.3 * (9 / 12));
		expect(ill.rects[0].width).toBeCloseTo(0.3 * (3 / 12));
	});

	it("share a run out evenly where its advances do not fit its text", () => {
		const run = { text: "ab", rect: { x: 0, y: 0.1, width: 0.2, height: 0.02 }, advances: [5] };
		const [word] = pageWordsOf([{ top: 0.1, bottom: 0.12, text: "ab", runs: [run] }], 2);
		expect(word.rects[0].width).toBeCloseTo(0.2);
		expect(word.rects[0].x).toBe(0);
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
