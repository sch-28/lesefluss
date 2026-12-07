// @vitest-environment node
import { describe, expect, it } from "vitest";
import { pageStatus, textStatus } from "../status-values";

const chapters = [
	{ title: "One", startWord: 0 },
	{ title: "Two", startWord: 1000 },
];

describe("a text book's status", () => {
	it("in scroll times what is left in the chapter and shows no page", () => {
		const values = textStatus({
			word: 400,
			wordCount: 2000,
			chapters,
			pagesIn: null,
			paceWpm: 200,
		});
		expect(values).toEqual({
			page: null,
			percent: "20%",
			chapterTitle: "One",
			chapterLeft: "3 min left in chapter",
		});
	});

	it("in pages counts the chapter's screens and what is left of them, never minutes", () => {
		const spans: { start: number; end: number }[] = [];
		const values = textStatus({
			word: 1200,
			wordCount: 2000,
			chapters,
			pagesIn: (span) => {
				spans.push(span);
				return { page: 3, pages: 8 };
			},
			paceWpm: 200,
		});
		expect(spans).toEqual([{ start: 1000, end: 2000 }]);
		expect(values?.page).toBe("3 of 8 in chapter");
		expect(values?.chapterLeft).toBe("5 pages left in chapter");
		expect(values?.chapterTitle).toBe("Two");
	});

	it("follows a turn and a chapter change", () => {
		const at = (word: number, page: number) =>
			textStatus({
				word,
				wordCount: 2000,
				chapters,
				pagesIn: () => ({ page, pages: 4 }),
				paceWpm: 200,
			});
		expect(at(900, 3)?.chapterLeft).toBe("1 page left in chapter");
		expect(at(950, 4)?.chapterLeft).toBe("Last page in chapter");
		expect(at(1000, 1)).toMatchObject({ chapterTitle: "Two", page: "1 of 4 in chapter" });
	});

	it("in pages tells nothing while the screen on show is not the word's, never minutes", () => {
		const values = textStatus({
			word: 900,
			wordCount: 2000,
			chapters,
			pagesIn: () => null,
			paceWpm: 200,
		});
		expect(values).toBeNull();
	});

	it("without chapters counts the book's screens and has no chapter facts", () => {
		const values = textStatus({
			word: 500,
			wordCount: 1000,
			chapters: [],
			pagesIn: () => ({ page: 2, pages: 4 }),
			paceWpm: 200,
		});
		expect(values).toEqual({
			page: "2 of 4",
			percent: "50%",
			chapterTitle: null,
			chapterLeft: null,
		});
	});
});

describe("a page view's status", () => {
	const pageOf = (position: number) => Math.floor(position / 10);
	const pageChapters = [
		{ title: "Intro", startWord: 0 },
		{ title: "Story", startWord: 50 },
	];

	it("shows the real page and the pages left in the chapter", () => {
		const values = pageStatus({
			page: 2,
			pageCount: 10,
			position: 20,
			wordCount: 100,
			chapters: pageChapters,
			pageOf,
		});
		expect(values).toEqual({
			page: "Page 3 of 10",
			percent: "30%",
			chapterTitle: "Intro",
			chapterLeft: "2 pages left in chapter",
		});
	});

	it("counts to the book's end in the last chapter", () => {
		const values = pageStatus({
			page: 9,
			pageCount: 10,
			position: 90,
			wordCount: 100,
			chapters: pageChapters,
			pageOf,
		});
		expect(values?.chapterLeft).toBe("Last page in chapter");
		expect(values?.chapterTitle).toBe("Story");
	});
});
