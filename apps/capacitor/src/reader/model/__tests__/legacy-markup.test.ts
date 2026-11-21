import { WordIndex } from "@lesefluss/core";
import { describe, expect, it } from "vitest";
import { buildChapterHeadingMap } from "../../../pages/reader/chapter-headings";
import { buildParagraphIndex, paragraphWordEntries } from "../../../pages/reader/paragraph-index";
import { assertRenderInvariant } from "../../dom/render-invariant";
import { renderSection } from "../../dom/render-section";
import { buildBookModel } from "../book-model";
import type { LegacyColumns } from "../legacy-markup";

const text = [
	"# Erster Teil",
	"Über Straßen — „weit“ und 🌍 fern.",
	"Noch ein Absatz mit https://example.org/a, und mehr.",
	"## Kapitel zwei",
	"Text nach der Überschrift.",
	"Ein Kapitel ohne Überschrift beginnt hier.",
	"Mitten im Absatz beginnt eines.",
	"   ",
	"Siehe Quelle hier am Ende.",
].join("\n\n");

const index = WordIndex.build(text);
const legacy = buildParagraphIndex(text);
const entries = paragraphWordEntries(
	legacy.paragraphs,
	legacy.paragraphOffsets,
	legacy.contentByteLength,
	index,
);
const startWords = legacy.paragraphOffsets.map((b) => index.firstShownWord(b));
const firstWordOf = (paragraph: number) => startWords[paragraph];
const charStarts = legacy.paragraphs.map((_, p) =>
	legacy.paragraphs.slice(0, p).reduce((sum, para) => sum + para.length + 2, 0),
);
const paragraphAt = (char: number) => {
	let p = 0;
	while (p + 1 < charStarts.length && charStarts[p + 1] <= char) p++;
	return p;
};

const columns: LegacyColumns = {
	chapters: [
		{ title: "Erster Teil", startWord: firstWordOf(0) },
		{ title: "Kapitel zwei", startWord: firstWordOf(3) - 1 },
		{ title: "Ohne Überschrift", startWord: firstWordOf(5) },
		{ title: "Mitten", startWord: firstWordOf(6) + 2 },
	],
	links: [
		{ href: "https://quelle.example", startWord: firstWordOf(8) + 1, endWord: firstWordOf(8) + 2 },
	],
	images: [
		{ word: firstWordOf(4), key: "img-1", alt: "Karte" },
		{ word: index.wordCount, key: "img-end", alt: "" },
	],
};

const model = buildBookModel(text, null, index, columns);
const blockAt = (char: number) => model.markup.blocks.find((b) => b.start <= char && char < b.end);

describe("legacy books in the book format", () => {
	it("puts every word in the paragraph the legacy reader shows it in, at the same characters", () => {
		entries.forEach((words, p) => {
			for (const { wordIndex, charStart } of words) {
				const char = model.wordChars[wordIndex];
				expect(char).toBe(charStarts[p] + charStart);
				expect(blockAt(char)?.start).toBe(blockAt(model.wordChars[words[0].wordIndex])?.start);
			}
		});
		expect(model.markup.blocks).toHaveLength(entries.filter((w) => w.length > 0).length);
	});

	it("reads '#' lines as headings and keeps their marker as hidden canonical text", () => {
		expect(model.markup.headings.map((h) => [text.slice(h.start, h.end), h.level])).toEqual([
			["Erster Teil", 1],
			["Kapitel zwei", 2],
		]);
		expect(model.hidden?.map((h) => text.slice(h.start, h.end))).toEqual(["# ", "## "]);
	});

	it("shows a TOC title where the legacy reader does, and only there", () => {
		const legacyTitles = buildChapterHeadingMap(columns.chapters, legacy.paragraphs, startWords);
		const titles = [...(model.titles ?? new Map())].map(([at, title]) => [paragraphAt(at), title]);
		expect(titles).toEqual([...legacyTitles]);
		expect(titles).toEqual([[5, "Ohne Überschrift"]]);
	});

	it("starts a chapter stored one word early at its heading, and a mid-paragraph one at its paragraph", () => {
		const starts = model.sections.map((s) => s.startWord);
		expect(starts).toEqual([0, firstWordOf(3), firstWordOf(5), firstWordOf(6)]);
		expect(text.slice(model.sections[1].start).startsWith("## Kapitel zwei")).toBe(true);
	});

	it("links the stored ranges and the bare URLs", () => {
		expect(
			model.markup.marks.map((m) => [m.type === "link" && m.href, text.slice(m.start, m.end)]),
		).toEqual([
			["https://quelle.example", "Quelle hier"],
			["https://example.org/a", "https://example.org/a"],
		]);
	});

	it("puts an image before the paragraph of its word, and one past the end after the text", () => {
		expect(model.markup.imageAnchors.map((a) => [a.image, a.at])).toEqual([
			["img-1", blockAt(model.wordChars[firstWordOf(4)])?.start],
			["img-end", text.length],
		]);
	});

	it("renders each section as its exact canonical slice, markers hidden, titles outside the text", () => {
		const doc = document.implementation.createHTMLDocument();
		const roots = model.sections.map((s) => renderSection(model, s, {}, doc));
		for (const [i, s] of model.sections.entries()) assertRenderInvariant(roots[i], text, s);
		const markers = roots.flatMap((r) => [...r.querySelectorAll(".lf-alt-hidden")]);
		expect(markers.map((m) => [m.textContent, m.getAttribute("aria-hidden")])).toEqual([
			["#", "true"],
			["##", "true"],
		]);
		expect(roots[0].querySelector("h1")?.textContent).toBe("Erster Teil");
		expect(roots[1].querySelector("h2")?.textContent).toBe("Kapitel zwei");
		const title = roots[2].querySelector(".lf-chapter-title");
		expect([title?.textContent, title?.hasAttribute("data-nc")]).toEqual([
			"Ohne Überschrift",
			true,
		]);
	});
});
