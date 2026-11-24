import { type BookMarkup, serializeBookMarkup, textOffset, WordIndex } from "@lesefluss/core";
import { describe, expect, it } from "vitest";
import { renderSection } from "../../../reader/dom/render-section";
import { buildBookModel } from "../../../reader/model/book-model";
import { legacyHeadingLines, withLegacyHeadings } from "../legacy-headings";

// A 2.x EPUB text: the first `#` line came from an `<h1>`, the second the old importer injected from the TOC.
const TEXT =
	"# Chapter One\n\nIt was a dark night.\n\n## The Map\n\nAn island lay ahead.\n\nCode: # not a heading.";

function projected(): BookMarkup {
	const at = (s: string) => {
		const start = TEXT.indexOf(s);
		return { start: textOffset(start), end: textOffset(start + s.length) };
	};
	return {
		formatVersion: 1,
		blocks: [
			{ kind: "paragraph", ...at("Chapter One") },
			{ kind: "paragraph", ...at("It was a dark night.") },
			{ kind: "paragraph", ...at("An island lay ahead.") },
			{ kind: "paragraph", ...at("Code: # not a heading.") },
		],
		marks: [],
		headings: [{ ...at("Chapter One"), level: 1 }],
		chapters: [],
		imageAnchors: [],
		pageBreaks: [],
	} as BookMarkup;
}

function visibleText(el: Element): string {
	const clone = el.cloneNode(true) as Element;
	for (const hidden of clone.querySelectorAll(".lf-alt-hidden")) hidden.remove();
	return clone.textContent ?? "";
}

describe("styling a 2.x book with `# ` heading lines", () => {
	it("reads each heading line's words and level", () => {
		expect(legacyHeadingLines(TEXT).map((h) => [TEXT.slice(h.start, h.end), h.level])).toEqual([
			["Chapter One", 1],
			["The Map", 2],
		]);
	});

	it("adds a heading only for a line the projected markup has none for", () => {
		const markup = withLegacyHeadings(projected(), TEXT);
		expect(markup.headings.map((h) => TEXT.slice(h.start, h.end))).toEqual([
			"Chapter One",
			"The Map",
		]);
		expect(withLegacyHeadings(markup, TEXT)).toBe(markup);
	});

	it("shows no `# ` marker in the new reader, and both lines as headings, the text unchanged", () => {
		const markup = withLegacyHeadings(projected(), TEXT);
		const index = WordIndex.build(TEXT, 2);
		const model = buildBookModel(TEXT, serializeBookMarkup(markup), index);
		expect(model.markupRejected).toBe(false);
		const el = renderSection(model, model.sections[0]);
		expect(el.querySelector("h1")?.textContent).toBe("Chapter One");
		expect(el.querySelector("h2")?.textContent).toBe("The Map");
		expect(visibleText(el)).not.toMatch(/#{1,6} (Chapter|The)/);
		expect(visibleText(el)).toContain("Code: # not a heading.");
		expect(el.textContent).toBe(TEXT);
	});
});
