import {
	type BookMarkup,
	type Heading,
	serializeBookMarkup,
	textOffset,
	WordIndex,
} from "@lesefluss/core";
import { afterEach, describe, expect, it } from "vitest";
import { type Rendered, render } from "../../../test/render";
import { buildChapterHeadingMap } from "../chapter-headings";
import { markupHeadingLevelOf, markupHeadingLevels } from "../markup-headings";
import Paragraph from "../paragraph";
import { buildParagraphIndex, paragraphWordEntries } from "../paragraph-index";

// No importer writes the book format yet (LESE-85.2): these fixtures are made with the core codec.
const CONTENT =
	"Chapter One\n\nIt was a 日本 morning.\n\n# a shell comment\n\nPart Two\n\nThe end.";

function markupWith(headings: { text: string; level: Heading["level"] }[]): string {
	const markup: BookMarkup = {
		formatVersion: 1,
		blocks: [],
		marks: [],
		headings: headings.map(({ text, level }) => {
			const start = CONTENT.indexOf(text);
			return { start: textOffset(start), end: textOffset(start + text.length), level };
		}),
		chapters: [],
		imageAnchors: [],
		pageBreaks: [],
	};
	return serializeBookMarkup(markup);
}

const MARKUP = markupWith([
	{ text: "Chapter One", level: 1 },
	{ text: "Part Two", level: 2 },
]);

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
});

describe("out-of-band headings in the legacy reader", () => {
	const { paragraphs } = buildParagraphIndex(CONTENT);

	it("maps each markup heading onto the paragraph it covers", () => {
		expect([...(markupHeadingLevels(MARKUP, CONTENT, paragraphs) ?? [])]).toEqual([
			[0, 1],
			[3, 2],
		]);
	});

	it("leaves a paragraph plain when a heading covers only part of it", () => {
		expect(
			markupHeadingLevels(markupWith([{ text: "日本", level: 1 }]), CONTENT, paragraphs)?.size,
		).toBe(0);
	});

	it("keeps in-band headings for a book without markup or with unreadable markup", () => {
		expect(markupHeadingLevels(null, CONTENT, paragraphs)).toBeNull();
		expect(markupHeadingLevels("{not json", CONTENT, paragraphs)).toBeNull();
		expect(markupHeadingLevelOf(null, 2)).toBeUndefined();
	});

	it("renders markup headings as headings and a literal `# ` paragraph as text, with all of the text", async () => {
		const wi = WordIndex.build(CONTENT, 2);
		const index = buildParagraphIndex(CONTENT);
		const entries = paragraphWordEntries(
			index.paragraphs,
			index.paragraphOffsets,
			index.contentByteLength,
			wi,
		);
		const levels = markupHeadingLevels(MARKUP, CONTENT, index.paragraphs);
		view = await render(
			<div>
				{index.paragraphs.map((text, i) => (
					<Paragraph
						// biome-ignore lint/suspicious/noArrayIndexKey: fixed fixture paragraphs
						key={i}
						text={text}
						entries={entries[i]}
						activeWord={-1}
						showActiveWordUnderline={false}
						headingLevel={markupHeadingLevelOf(levels, i)}
					/>
				))}
			</div>,
		);
		const h2 = view.container.querySelector("h2.reader-heading-1");
		const h3 = view.container.querySelector("h3.reader-heading-2");
		expect(h2?.textContent).toBe("Chapter One");
		expect(h3?.textContent).toBe("Part Two");
		expect(view.container.querySelectorAll("h2, h3")).toHaveLength(2);
		const blocks = [...(view.container.firstElementChild?.children ?? [])].map(
			(el) => el.textContent,
		);
		expect(blocks).toEqual(CONTENT.split("\n\n"));
	});

	it("shows the TOC fallback title only where the markup has no heading", () => {
		const { paragraphStartWords } = startWords(CONTENT, 2);
		const chapters = [
			{ title: "Chapter One", startWord: paragraphStartWords[0] },
			{ title: "Shell", startWord: paragraphStartWords[2] },
		];
		const levels = markupHeadingLevels(MARKUP, CONTENT, paragraphs);
		expect([...buildChapterHeadingMap(chapters, paragraphs, paragraphStartWords, levels)]).toEqual([
			[2, "Shell"],
		]);
	});
});

describe("a styled 2.x book: projected headings on the old importer's `# ` lines", () => {
	const STYLED = "# Chapter One\n\nIt was a morning.\n\n## Part Two\n\nThe end.";
	const at = (text: string) => {
		const start = STYLED.indexOf(text);
		return { start: textOffset(start), end: textOffset(start + text.length) };
	};
	const markup = serializeBookMarkup({
		formatVersion: 1,
		blocks: [],
		marks: [],
		headings: [
			{ ...at("Chapter One"), level: 1 },
			{ ...at("Part Two"), level: 2 },
		],
		chapters: [],
		imageAnchors: [],
		pageBreaks: [],
	} as BookMarkup);

	it("renders each `# ` line as its heading without the marker", async () => {
		const wi = WordIndex.build(STYLED, 2);
		const index = buildParagraphIndex(STYLED);
		const entries = paragraphWordEntries(
			index.paragraphs,
			index.paragraphOffsets,
			index.contentByteLength,
			wi,
		);
		const levels = markupHeadingLevels(markup, STYLED, index.paragraphs);
		expect([...(levels ?? [])]).toEqual([
			[0, 1],
			[2, 2],
		]);
		view = await render(
			<div>
				{index.paragraphs.map((text, i) => (
					<Paragraph
						// biome-ignore lint/suspicious/noArrayIndexKey: fixed fixture paragraphs
						key={i}
						text={text}
						entries={entries[i]}
						activeWord={-1}
						showActiveWordUnderline={false}
						headingLevel={markupHeadingLevelOf(levels, i)}
					/>
				))}
			</div>,
		);
		expect(view.container.querySelector("h2")?.textContent).toBe("Chapter One");
		expect(view.container.querySelector("h3")?.textContent).toBe("Part Two");
		expect(view.container.textContent).not.toContain("#");
	});
});

describe("a tokenizer v2 book in the legacy reader", () => {
	it("shows the stored word where the book's v2 word index puts it", async () => {
		const v2 = WordIndex.build(CONTENT, 2);
		const v1 = WordIndex.build(CONTENT, 1);
		expect(v2.wordCount).not.toBe(v1.wordCount);

		const stored = v2.listEntries().findIndex((e) => e.word === "本");
		const index = buildParagraphIndex(CONTENT);
		const entries = paragraphWordEntries(
			index.paragraphs,
			index.paragraphOffsets,
			index.contentByteLength,
			v2,
		);
		const p = startWords(CONTENT, 2).paragraphIndexOf(stored);
		view = await render(
			<Paragraph
				text={index.paragraphs[p]}
				entries={entries[p]}
				activeWord={stored}
				showActiveWordUnderline
			/>,
		);
		const span = view.container.querySelector(`[data-word="${stored}"]`);
		expect(span?.textContent?.trim()).toBe("本");
		expect(span?.classList.contains("word-active")).toBe(true);
	});
});

function startWords(content: string, version: 1 | 2) {
	const wi = WordIndex.build(content, version);
	const { paragraphOffsets } = buildParagraphIndex(content);
	const paragraphStartWords = paragraphOffsets.map((b) => wi.firstShownWord(b));
	return {
		paragraphStartWords,
		paragraphIndexOf: (word: number) =>
			paragraphStartWords.filter((start) => start <= word).length - 1,
	};
}
