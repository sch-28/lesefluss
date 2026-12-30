import { describe, expect, it } from "vitest";
import { findInText } from "../find-in-text";
import { PASSAGE_CHARS } from "../passages";

const words = (text: string, query: string) =>
	findInText(text, query).map((hit) => hit.matches.map(([s, e]) => text.slice(s, e)));

describe("findInText", () => {
	it("ignores case and accents both ways", () => {
		expect(words("Ein Café. Ein CAFE.", "cafe")).toEqual([["Café"], ["CAFE"]]);
		expect(words("Ein Cafe.", "café")).toEqual([["Cafe"]]);
	});

	it("finds every word of the query in any order, each hit a run holding them all", () => {
		const text = "The cat sat. A running dog barked at the dog.";
		expect(words(text, "dog running")).toEqual([["running", "dog"]]);
		expect(findInText(text, "dog running")[0]?.start).toBe(text.indexOf("running"));
	});

	it("takes the tighter of two overlapping runs, so a phrase is found where it stands", () => {
		const text = "Paragraph 29 contains text. Paragraph 30 contains text.";
		expect(words(text, "Paragraph 30 contains")).toEqual([["Paragraph", "30", "contains"]]);
		expect(findInText(text, "Paragraph 30 contains")[0]?.start).toBe(text.indexOf("Paragraph 30"));
	});

	it("matches whole words, the last word as the start of one", () => {
		expect(words("cat category concat", "cat")).toEqual([["cat"], ["category"]]);
		expect(words("cat category concat", "cat dog")).toEqual([]);
		expect(words("big cat category", "cat big")).toEqual([["big", "cat"]]);
	});

	it("matches a word with an apostrophe or hyphen as its parts in a row, as the index's phrase does", () => {
		expect(words("I said to the man: don't go.", "don't")).toEqual([["don't"]]);
		expect(words("Don Quixote rode to the mill.", "don't")).toEqual([]);
		expect(words("well known, a well-known man", "well-known man")).toEqual([
			["well-known", "man"],
		]);
	});

	it("needs every word in one index passage, as the library search does", () => {
		const far = `alpha ${"x ".repeat(PASSAGE_CHARS)}omega`;
		expect(findInText(far, "alpha omega")).toEqual([]);
		expect(words("alpha and omega", "alpha omega")).toEqual([["alpha", "omega"]]);
	});

	it("stops at the limit and is empty without a word to search", () => {
		expect(findInText("a a a a a", "a", 3)).toHaveLength(3);
		expect(findInText("a ... b", "...")).toEqual([]);
		expect(findInText("", "a")).toEqual([]);
	});
});
