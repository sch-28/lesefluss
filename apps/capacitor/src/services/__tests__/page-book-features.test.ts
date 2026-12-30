import { wordPos } from "@lesefluss/core";
import { describe, expect, it } from "vitest";
import { buildLibraryItems } from "../../pages/library/sort-filter";
import { pageBookmarkRows } from "../../reader/shell/page-bookmark-rows";
import { pageSpan } from "../../reader/shell/page-span";
import { makeBook } from "../../test/book-fixture";
import type { Bookmark } from "../db/schema";
import { pageCountOf, pageProgressLabel, sourceFormatOf } from "../page-books";
import { finishedCardData } from "../share-card/card-data";

const PAGES = 200;
const pageBook = () =>
	makeBook({
		id: "comic",
		positionUnit: "page",
		wordCount: PAGES * 1000,
		wordPosition: wordPos(11_400),
	});

const mark = (id: string, word: number, label: string | null = null): Bookmark => ({
	id,
	bookId: "comic",
	word: wordPos(word),
	label,
	deleted: false,
	createdAt: 1,
	updatedAt: 1,
});

describe("a page book's names", () => {
	it.each([
		[0, "Page 1 of 200"],
		[11_400, "Page 12 of 200"],
		[199_999, "Page 200 of 200"],
		[250_000, "Page 200 of 200"],
	])("position %i reads %s", (wordPosition, label) => {
		expect(pageProgressLabel({ wordCount: PAGES * 1000, wordPosition })).toBe(label);
	});

	it("counts its pages from its position count", () => {
		expect(pageCountOf(pageBook())).toBe(PAGES);
	});
});

describe("a page book's bookmarks", () => {
	it("are found anywhere on their page", () => {
		expect(pageSpan(11)).toEqual({ from: 11_000, to: 11_999 });
	});

	it("are not listed past the last page of a shorter file", () => {
		const rows = pageBookmarkRows([mark("a", 1_000), mark("b", 2_000)], [], 2);
		expect(rows.map((r) => r.word)).toEqual([1_000]);
	});

	it("are each named by their page and open at it", () => {
		const chapters = [
			{ title: "Issue 1", startWord: 0 },
			{ title: "Issue 2", startWord: 100_000 },
		];
		const rows = pageBookmarkRows(
			[mark("a", 11_000), mark("b", 150_000, "Fight")],
			chapters,
			PAGES,
		);
		expect(rows.map((r) => [r.word, r.firstLine, r.chapterTitle, r.label, r.percent])).toEqual([
			[11_000, "Page 12 of 200", "Issue 1", null, 6],
			[150_000, "Page 151 of 200", "Issue 2", "Fight", 75],
		]);
	});
});

describe("a page book's finished card", () => {
	it("shows time, days and pages, never words or a speed", () => {
		const card = finishedCardData({
			book: {
				title: "Saga",
				author: null,
				coverImage: null,
				wordCount: PAGES * 1000,
				finishedAt: new Date(2026, 10, 18).getTime(),
				positionUnit: "page",
			},
			sessions: [
				{
					mode: "page",
					startedAt: new Date(2026, 10, 17, 20).getTime(),
					durationMs: 3_600_000,
					wordsRead: 0,
				},
			],
			model: undefined,
		});
		if (card.kind !== "book") throw new Error("book card expected");
		expect(card.tiles.map((t) => [t.label, t.value])).toEqual([
			["Time", "1h"],
			["Days", "1"],
			["Pages", "200"],
		]);
	});
});

describe("a page book in the library", () => {
	it("has no word length to filter or sort by", () => {
		const [comic, novel] = buildLibraryItems(
			[pageBook(), makeBook({ id: "novel", wordCount: 90_000 })],
			[],
			new Map(),
			0,
		);
		expect(comic.facets.wordCount).toBeNull();
		expect(comic.sortKey.words).toBeNull();
		expect(novel.facets.wordCount).toBe(90_000);
		expect(novel.sortKey.words).toBe(90_000);
	});
});

describe("a page book's format (LESE-377)", () => {
	const streamed = { positionUnit: "page", fileFormat: "txt" };
	it("names a streamed book's format from its path when it kept no original", () => {
		expect(sourceFormatOf({ ...streamed, sourcePath: "/Comics/Saga 01.CBZ" })).toBe("cbz");
		expect(sourceFormatOf({ ...streamed, copyPath: "/x/a.pdf", sourcePath: "/y/b.cbr" })).toBe(
			"pdf",
		);
		expect(sourceFormatOf({ ...streamed, sourcePath: "/x/notes.md" })).toBe("txt");
	});

	it("keeps a stored format over the path", () => {
		expect(sourceFormatOf({ positionUnit: "page", fileFormat: "cbr", sourcePath: "/a.pdf" })).toBe(
			"cbr",
		);
	});
});
