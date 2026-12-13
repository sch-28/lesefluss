import { describe, expect, it } from "vitest";
import type { Highlight } from "../../db/schema";
import { searchBookHighlights } from "../book-search";

const highlight = (id: string, startWord: number, text: string | null, note: string | null) =>
	({
		id,
		bookId: "b1",
		startWord,
		startCharInWord: 0,
		endWord: startWord + 1,
		endCharInWord: 0,
		color: "yellow",
		text,
		note,
		createdAt: 1,
		updatedAt: 1,
	}) as Highlight;

describe("searchBookHighlights", () => {
	const marks = [
		highlight("late", 900, "The Spice must flow", null),
		highlight("note", 100, "a plain line", "spice again"),
		highlight("other", 500, "nothing here", "or here"),
	];

	it("finds a query in a highlight's text or its note, any case, in reading order, at its share of the book", () => {
		const found = searchBookHighlights(marks, " spice ", 1000);
		expect(found.map((r) => [r.id, r.word, r.place])).toEqual([
			["note", 100, "10%"],
			["late", 900, "90%"],
		]);
		expect(found[0]?.sub?.matches).toEqual([[0, 5]]);
		expect(found[1]?.title.matches).toEqual([[4, 9]]);
	});

	it("finds nothing for an empty query", () => {
		expect(searchBookHighlights(marks, "  ", 1000)).toEqual([]);
	});
});
