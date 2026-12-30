import { WordIndex } from "@lesefluss/core";
import { describe, expect, it } from "vitest";
import { findInText } from "@/services/search/find-in-text";
import { sliceContext } from "../rsvp-engine";
import { hitSnippet } from "../search-modal";

const snippetOf = (text: string, query: string, nth = 0) =>
	hitSnippet(text, findInText(text, query)[nth]).text;

const STYLED =
	"# DRAMATIS PERSONAE\n\nGoldsmith, a jeweller.\n\n## Chapter 3: Snakebite\n\nThe snake bit him. Say # 1 aloud.";

describe("an old importer's `# ` heading markers outside the page", () => {
	it("are not in search snippets, while a `#` inside a line stays", () => {
		const snippet = snippetOf(STYLED, "Goldsmith");
		expect(snippet).toContain("DRAMATIS PERSONAE");
		expect(snippet).not.toMatch(/(^|\s)#{1,6} [A-Z]/);
		const late = snippetOf(STYLED, "aloud");
		expect(late).toContain("Say # 1");
		expect(late).not.toContain("## Chapter");
	});

	it("keeps a marker the snippet starts in the middle of a line", () => {
		const text = `${"x".repeat(50)} ## not a heading here`;
		expect(snippetOf(text, "here")).toContain("## not");
	});

	it("are not in the RSVP context, and the heading after one still starts a paragraph", () => {
		const words = [...WordIndex.build(STYLED, 2).listEntries()];
		const focal = words.findIndex((w) => w.word === "bit");
		const { prev } = sliceContext(words, focal);
		expect(prev.map((w) => w.word)).not.toContain("#");
		expect(prev.map((w) => w.word)).not.toContain("##");
		expect(prev.find((w) => w.word === "Chapter")?.breakBefore).toBe(true);
		const { next } = sliceContext(words, 0);
		expect(next.map((w) => w.word)).toContain("#");
	});
});
