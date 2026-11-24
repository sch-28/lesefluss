import { WordIndex } from "@lesefluss/core";
import { describe, expect, it } from "vitest";
import { sliceContext } from "../rsvp-engine";
import { buildResults } from "../search-modal";

const STYLED =
	"# DRAMATIS PERSONAE\n\nGoldsmith, a jeweller.\n\n## Chapter 3: Snakebite\n\nThe snake bit him. Say # 1 aloud.";

describe("an old importer's `# ` heading markers outside the page", () => {
	it("are not in search snippets, while a `#` inside a line stays", () => {
		const [hit] = buildResults(STYLED, "Goldsmith");
		const snippet = hit.parts.map((p) => p.text).join("");
		expect(snippet).toContain("DRAMATIS PERSONAE");
		expect(snippet).not.toMatch(/(^|\n)#/);
		const [late] = buildResults(STYLED, "aloud");
		expect(late.parts[0].text).toContain("Say # 1");
		expect(late.parts[0].text).not.toContain("## Chapter");
	});

	it("keeps a marker the snippet starts in the middle of a line", () => {
		const text = `${"x".repeat(50)} ## not a heading here`;
		const [hit] = buildResults(text, "here");
		expect(hit.parts[0].text).toContain("## not");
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
