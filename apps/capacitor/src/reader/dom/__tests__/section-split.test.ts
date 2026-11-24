import { type BookMarkup, serializeBookMarkup, textOffset, WordIndex } from "@lesefluss/core";
import { describe, expect, it } from "vitest";
import {
	type BookModel,
	buildBookModel,
	MAX_SECTION_WORDS,
	sectionOfWord,
	wordAtOrAfterChar,
} from "../../model/book-model";
import { assertRenderInvariant } from "../render-invariant";
import { renderSection } from "../render-section";
import { SectionTextMap } from "../word-ranges";
import { block, TextBuilder } from "./fixture";

const WORDS = ["the", "river", "ran", "quietly", "past", "Mr.", "Darcy's", "house,", "and", "she"];

function sentence(seed: number, words: number): string {
	const out: string[] = [];
	for (let w = 0; w < words; w++) out.push(WORDS[(seed * 7 + w * 3) % WORDS.length]);
	return `${out.join(" ")}.`;
}

/** A plain-text book whose paragraphs are single lines: no blank line anywhere. */
function singleNewlineTxt(words: number): string {
	const lines: string[] = [];
	let count = 0;
	for (let i = 0; count < words; i++) {
		const n = 8 + (i % 9);
		lines.push(sentence(i, n));
		count += n;
	}
	return lines.join("\n");
}

/** An EPUB chapter file whose whole body is one `<section>`, chapters at its child paragraphs. */
function sectionWrappedChapter(paragraphCount: number): { text: string; markup: BookMarkup } {
	const t = new TextBuilder();
	const children = [];
	const chapters = [];
	for (let i = 0; i < paragraphCount; i++) {
		if (i > 0) t.add("\n\n");
		const range = t.add(`${sentence(i, 40)} ${sentence(i + 1, 40)}`);
		children.push(block("paragraph", range));
		if (i % 400 === 0) chapters.push({ title: `Part ${i / 400 + 1}`, start: range.start });
	}
	const wrapper = block("generic", { start: 0, end: t.text.length }, { tag: "section", children });
	return {
		text: t.text,
		markup: {
			formatVersion: 1,
			blocks: [wrapper],
			marks: [],
			headings: [],
			chapters,
			imageAnchors: [],
			pageBreaks: [],
		} as unknown as BookMarkup,
	};
}

function tokenEnd(model: BookModel, word: number): number {
	const { wordChars, text } = model;
	const limit = word + 1 < wordChars.length ? wordChars[word + 1] : text.length;
	let end = wordChars[word];
	while (end < limit && !/\s/.test(text[end])) end++;
	return end;
}

/**
 * Renders every section and checks the round trip: the sections tile the text,
 * no word straddles a cut, each section's DOM text is its slice, and the words
 * around every cut (where positions, highlights and search hits land) resolve
 * through the DOM to the tokenizer's words.
 */
function expectRoundTrip(model: BookModel, index: WordIndex): void {
	const { sections, wordChars, text } = model;
	expect(wordChars.length).toBe(index.wordCount);
	for (let w = 0; w < wordChars.length; w += 997) expect(wordChars[w]).toBe(index.charOf(w));
	expect(sections[0].start).toBe(0);
	expect(sections.at(-1)?.end).toBe(text.length);

	const maps = sections.map((section, i) => {
		if (i > 0) expect(section.start).toBe(sections[i - 1].end);
		const root = renderSection(model, section);
		assertRenderInvariant(root, text, section);
		return new SectionTextMap(model, section, root);
	});

	for (const section of sections.slice(1)) {
		const before = section.startWord - 1;
		if (before >= 0) expect(tokenEnd(model, before)).toBeLessThanOrEqual(section.start);
		for (let w = Math.max(0, section.startWord - 3); w < section.startWord + 3; w++) {
			if (w >= wordChars.length) break;
			const owner = sectionOfWord(model, w);
			expect(wordChars[w]).toBeGreaterThanOrEqual(owner.start);
			expect(wordChars[w]).toBeLessThan(owner.end);
			const map = maps[owner.index];
			const range = map.wordRange(w);
			expect(range?.toString()).toBe(text.slice(wordChars[w], tokenEnd(model, w)));
			if (range) expect(map.wordAt(range.startContainer, range.startOffset)).toBe(w);
		}
		// A highlight or search hit across the cut keeps the same words on both sides.
		const hitStart = wordChars[Math.max(0, section.startWord - 2)];
		const hitEnd = tokenEnd(model, Math.min(wordChars.length - 1, section.startWord + 1));
		const first = wordAtOrAfterChar(wordChars, hitStart);
		const last = wordAtOrAfterChar(wordChars, hitEnd) - 1;
		const shown = [];
		for (let w = first; w <= last; w++)
			shown.push(maps[sectionOfWord(model, w).index].wordRange(w)?.toString());
		expect(shown.join(" ")).toBe(
			Array.from({ length: last - first + 1 }, (_, k) =>
				text.slice(wordChars[first + k], tokenEnd(model, first + k)),
			).join(" "),
		);
	}
}

describe("bounded sections", () => {
	it("splits a 300k-word text without blank lines into bounded sections at line breaks", () => {
		const text = singleNewlineTxt(300_000);
		const index = WordIndex.build(text);
		const model = buildBookModel(text, null, index);
		expect(model.markup.blocks).toHaveLength(1);
		expect(model.sections.length).toBeGreaterThanOrEqual(50);
		for (const s of model.sections) {
			expect(s.endWord - s.startWord).toBeLessThanOrEqual(MAX_SECTION_WORDS * 1.25 + 1);
		}
		for (const s of model.sections.slice(1)) expect(text[s.start - 1]).toBe("\n");
		expectRoundTrip(model, index);
	}, 60_000);

	it("splits a section-wrapped EPUB chapter at its chapters and child paragraphs", () => {
		const { text, markup } = sectionWrappedChapter(1200);
		const index = WordIndex.build(text);
		const model = buildBookModel(text, serializeBookMarkup(markup), index);
		expect(model.markupRejected).toBe(false);
		for (const chapter of markup.chapters)
			expect(model.sections.some((s) => s.start === chapter.start)).toBe(true);
		for (const s of model.sections) {
			expect(s.endWord - s.startWord).toBeLessThanOrEqual(MAX_SECTION_WORDS + 80);
			expect(s.blocks).toHaveLength(1);
		}
		expectRoundTrip(model, index);
	});

	it("continues an ordered list's numbering and drops the paragraph gap at a cut", () => {
		const t = new TextBuilder();
		const items = [];
		for (let i = 0; i < 30; i++) {
			if (i > 0) t.add("\n");
			items.push(block("listItem", t.add(sentence(i, 9))));
		}
		const list = block(
			"list",
			{ start: 0, end: t.text.length },
			{ ordered: true, startNumber: 3, children: items },
		);
		const markup = {
			formatVersion: 1,
			blocks: [list],
			marks: [],
			headings: [],
			chapters: [],
			imageAnchors: [],
			pageBreaks: [],
		} as unknown as BookMarkup;
		const index = WordIndex.build(t.text);
		const model = buildBookModel(t.text, serializeBookMarkup(markup), index, undefined, 50);
		expect(model.sections.length).toBeGreaterThan(1);
		const second = renderSection(model, model.sections[1]);
		const ol = second.querySelector("ol");
		const before = items.filter((item) => item.end <= model.sections[1].start).length;
		expect(ol?.getAttribute("start")).toBe(String(3 + before));
		expect(ol?.hasAttribute("data-cont")).toBe(true);
		expect(
			renderSection(model, model.sections[0]).querySelector("ol")?.hasAttribute("data-cut"),
		).toBe(true);
		expectRoundTrip(model, index);
	});

	it("starts a section at a chapter on a wrapper's child paragraph", () => {
		const { text, markup } = sectionWrappedChapter(3);
		const moved = {
			...markup,
			chapters: [{ title: "Late", start: textOffset(text.indexOf("\n\n") + 2) }],
		};
		const model = buildBookModel(text, serializeBookMarkup(moved), WordIndex.build(text));
		expect(model.sections.map((s) => s.start)).toEqual([0, text.indexOf("\n\n") + 2]);
	});
});
