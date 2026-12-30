import { PROFILE_HIGHLIGHT_MAX_CHARS } from "@lesefluss/core";
import { describe, expect, it } from "vitest";
import { isOverSnippetCap, quoteAttribution, quoteCardData, quoteText } from "../quote-card-data";

const book = { title: "Morning Star", author: "Pierce Brown", seriesId: null, chapterIndex: null };
const attribution = { title: "Morning Star", author: "Pierce Brown" };

describe("quoteAttribution", () => {
	it("names a plain book by its title and author", () => {
		expect(quoteAttribution(book, null)).toEqual(attribution);
	});

	it("names a serial chapter by its series and chapter number, like the export", () => {
		const chapter = { title: "Chapter 12", author: null, seriesId: "s1", chapterIndex: 11 };
		const series = { id: "s1", title: "Mother of Learning", author: "nobody103" };
		expect(quoteAttribution(chapter, series)).toEqual({
			title: "Mother of Learning · Ch. 12",
			author: "nobody103",
		});
	});
});

describe("quoteCardData", () => {
	const input = { text: "  Break the chains.\n ", note: "Darrow!", attribution, cover: "data:x" };

	it("leaves the note off unless it was chosen", () => {
		const card = quoteCardData({ ...input, includeNote: false });
		expect(card).toEqual({
			kind: "quote",
			kicker: "Highlight",
			quote: "Break the chains.",
			note: null,
			title: "Morning Star",
			author: "Pierce Brown",
			cover: "data:x",
		});
		expect(quoteCardData({ ...input, includeNote: true }).note).toBe("Darrow!");
	});

	it("drops a blank note even when chosen", () => {
		expect(quoteCardData({ ...input, note: "  ", includeNote: true }).note).toBeNull();
	});
});

describe("quoteText", () => {
	it("attributes the quote and adds the note only when chosen", () => {
		const text = quoteText({
			text: "Break the chains.",
			note: "Darrow!",
			includeNote: false,
			attribution,
		});
		expect(text).toBe("“Break the chains.”\n\n— Morning Star, Pierce Brown");
		expect(quoteText({ text: "x", note: "n", includeNote: true, attribution })).toContain(
			"My note: n",
		);
	});
});

describe("isOverSnippetCap", () => {
	it("is true only past the profile cap", () => {
		expect(isOverSnippetCap("a".repeat(PROFILE_HIGHLIGHT_MAX_CHARS))).toBe(false);
		expect(isOverSnippetCap("a".repeat(PROFILE_HIGHLIGHT_MAX_CHARS + 1))).toBe(true);
	});
});
