import { serializeBookMarkup, textOffset, WordIndex } from "@lesefluss/core";
import { describe, expect, it } from "vitest";
import { block, markupOf, modelOf } from "../../dom/__tests__/fixture";
import { buildBookModel, sectionOfWord, wordAtOrAfterChar } from "../book-model";

function paragraphs(count: number, words = 10) {
	const parts = Array.from({ length: count }, (_, i) =>
		Array.from({ length: words }, (_, w) => `p${i}w${w}`).join(" "),
	);
	const text = parts.join("\n\n");
	const blocks = [];
	let at = 0;
	for (const p of parts) {
		blocks.push(block("paragraph", { start: at, end: at + p.length }));
		at += p.length + 2;
	}
	return { text, blocks, starts: blocks.map((b) => b.start) };
}

function expectTiling(sections: { start: number; end: number }[], length: number) {
	expect(sections[0].start).toBe(0);
	expect(sections.at(-1)?.end).toBe(length);
	for (let i = 1; i < sections.length; i++) expect(sections[i].start).toBe(sections[i - 1].end);
}

describe("buildSections", () => {
	it("makes one section per chapter", () => {
		const { text, blocks, starts } = paragraphs(6);
		const chapters = [
			{ title: "One", start: textOffset(0) },
			{ title: "Two", start: textOffset(starts[2]) },
			{ title: "Three", start: textOffset(starts[5]) },
		];
		const model = modelOf(text, markupOf({ blocks, chapters }));
		expect(model.sections.map((s) => s.start)).toEqual([0, starts[2], starts[5]]);
		expect(model.sections.map((s) => s.blocks.length)).toEqual([2, 3, 1]);
		expect(model.sections.map((s) => s.startWord)).toEqual([0, 20, 50]);
		expectTiling(model.sections, text.length);
	});

	it("moves a chapter start inside a block back to the block's start", () => {
		const { text, blocks, starts } = paragraphs(3);
		const chapters = [{ title: "Mid", start: textOffset(starts[1] + 4) }];
		const model = modelOf(text, markupOf({ blocks, chapters }));
		expect(model.sections.map((s) => s.start)).toEqual([0, starts[1]]);
	});

	it("splits a long chapter, and a book without chapters, at block boundaries", () => {
		const { text, blocks, starts } = paragraphs(10);
		const model = modelOf(text, markupOf({ blocks }), 25);
		expect(model.sections.map((s) => s.start)).toEqual([0, starts[3], starts[6], starts[9]]);
		expectTiling(model.sections, text.length);
		for (const s of model.sections) expect(s.endWord - s.startWord).toBeLessThanOrEqual(30);
	});

	it("cuts a single block over the limit at word starts", () => {
		const { text, blocks } = paragraphs(1, 100);
		const model = modelOf(text, markupOf({ blocks }), 10);
		expect(model.sections.length).toBeGreaterThanOrEqual(10);
		expectTiling(model.sections, text.length);
		for (const s of model.sections.slice(1)) expect(model.wordChars[s.startWord]).toBe(s.start);
		for (const s of model.sections) expect(s.blocks).toEqual(blocks);
	});

	it("cuts a block over the limit at a line break near the limit", () => {
		const lines = Array.from({ length: 6 }, (_, l) =>
			Array.from({ length: 11 }, (_, w) => `l${l}w${w}`).join(" "),
		);
		const text = lines.join("\n");
		const model = modelOf(
			text,
			markupOf({ blocks: [block("paragraph", { start: 0, end: text.length })] }),
			10,
		);
		// The last piece is over the limit with no line break near it, so only that cut falls mid-line.
		const cuts = model.sections.slice(1).map((s) => text[s.start - 1]);
		expect(cuts.slice(0, -1).every((c) => c === "\n")).toBe(true);
		expect(cuts.length).toBeGreaterThan(3);
		expectTiling(model.sections, text.length);
	});

	it("aligns a chapter inside a wrapper to the child block and splits a long wrapper at its children", () => {
		const { text, blocks, starts } = paragraphs(10);
		const wrapper = block(
			"generic",
			{ start: 0, end: text.length },
			{ tag: "section", children: blocks },
		);
		const chapters = [
			{ title: "One", start: textOffset(0) },
			{ title: "Two", start: textOffset(starts[4] + 3) },
		];
		const model = modelOf(text, markupOf({ blocks: [wrapper], chapters }), 25);
		expect(model.sections.map((s) => s.start)).toEqual([0, starts[3], starts[4], starts[7]]);
		for (const s of model.sections) expect(s.blocks).toEqual([wrapper]);
		expectTiling(model.sections, text.length);
	});

	it("keeps sections of a book without long blocks as before", () => {
		const { text, blocks, starts } = paragraphs(10);
		const model = modelOf(text, markupOf({ blocks }), 25);
		expect(model.sections.map((s) => s.blocks.length)).toEqual([3, 3, 3, 1]);
		expect(model.sections.map((s) => s.start)).toEqual([0, starts[3], starts[6], starts[9]]);
	});

	it("gives an empty book one empty section", () => {
		const model = modelOf("", markupOf({}));
		expect(model.sections).toEqual([
			{ index: 0, start: 0, end: 0, startWord: 0, endWord: 0, blocks: [] },
		]);
	});
});

describe("buildBookModel", () => {
	it("reads the book's markup and falls back to blank-line paragraphs without it", () => {
		const { text, blocks } = paragraphs(3);
		const withMarkup = buildBookModel(
			text,
			serializeBookMarkup(markupOf({ blocks: blocks.slice(0, 1) })),
			WordIndex.build(text),
		);
		expect(withMarkup.markup.blocks).toHaveLength(1);
		const plain = buildBookModel(text, null, WordIndex.build(text));
		expect(plain.markup.blocks.map((b) => [b.start, b.end])).toEqual(
			blocks.map((b) => [b.start, b.end]),
		);
		const broken = buildBookModel(text, "{not json", WordIndex.build(text));
		expect(broken.markup.blocks).toHaveLength(3);
	});

	it("maps words to sections and chars to words", () => {
		const { text, blocks, starts } = paragraphs(4);
		const model = buildBookModel(
			text,
			serializeBookMarkup(
				markupOf({ blocks, chapters: [{ title: "B", start: textOffset(starts[2]) }] }),
			),
			WordIndex.build(text),
		);
		expect(sectionOfWord(model, 0).index).toBe(0);
		expect(sectionOfWord(model, 19).index).toBe(0);
		expect(sectionOfWord(model, 20).index).toBe(1);
		expect(sectionOfWord(model, 10_000).index).toBe(1);
		expect(wordAtOrAfterChar(model.wordChars, starts[1])).toBe(10);
		expect(wordAtOrAfterChar(model.wordChars, starts[1] + 1)).toBe(11);
		expect(wordAtOrAfterChar(model.wordChars, text.length)).toBe(40);
	});
});

describe("markup on an old importer's text", () => {
	it("hides the '#' marker before a heading the markup places after it", () => {
		const text = "# Title\n\nBody # not a marker.";
		const markup = markupOf({
			headings: [{ level: 1, start: textOffset(2), end: textOffset(7) }],
			blocks: [block("paragraph", { start: 9, end: text.length })],
		});
		const model = buildBookModel(text, serializeBookMarkup(markup), WordIndex.build(text, 1));
		expect(model.hidden?.map((h) => text.slice(h.start, h.end))).toEqual(["# "]);
	});
});
