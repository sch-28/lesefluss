import { wordPos } from "@lesefluss/core";
import { describe, expect, it } from "vitest";
import { makeBook } from "../../../test/book-fixture";
import { pageLabeller } from "../page-labels";

const comic = makeBook({
	id: "comic",
	positionUnit: "page",
	wordCount: 20_000,
	wordPosition: wordPos(11_500),
});
const novel = makeBook({ id: "novel", wordCount: 20_000, wordPosition: wordPos(11_500) });
const pages = pageLabeller([comic, novel]);

describe("pageLabeller (LESE-262.8 ac-4)", () => {
	it("names a page book's position by page beside the raw position a restore reads", () => {
		expect(pages.book({ bookId: "comic", wordPosition: 11_500 }, comic)).toEqual({
			bookId: "comic",
			wordPosition: 11_500,
			page: "Page 12 of 20",
		});
	});

	it("names a page book's bookmarks and sessions by page", () => {
		expect(pages.bookmark({ bookmarkId: "b", bookId: "comic", word: 19_999 })).toMatchObject({
			word: 19_999,
			page: "Page 20 of 20",
		});
		expect(
			pages.session({ bookId: "comic", startWord: 0, endWord: 3_000, furthestWord: 3_200 }),
		).toMatchObject({
			startPage: "Page 1 of 20",
			endPage: "Page 4 of 20",
			furthestPage: "Page 4 of 20",
		});
	});

	it("leaves a word book's rows and a row of an unknown book as they are", () => {
		const row = { bookId: "novel", word: 40 };
		expect(pages.bookmark(row)).toBe(row);
		expect(pages.book({ bookId: "novel" }, novel)).toEqual({ bookId: "novel" });
		expect(pages.session({ bookId: "gone", startWord: 0 })).toEqual({
			bookId: "gone",
			startWord: 0,
		});
	});
});
