import { WordIndex } from "@lesefluss/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Highlight } from "../db/schema";

const db = vi.hoisted(() => ({
	loadBookWordIndex: vi.fn(),
	updateHighlight: vi.fn(),
}));
vi.mock("../db/queries", () => ({ queries: db }));

const { fillMissingHighlightTexts, highlightTextFrom } = await import("../highlight-text");

const index = WordIndex.build("The quick brown fox jumps.");
const at = (startWord: number, endWord: number, startCharInWord = 0, endCharInWord = 0) =>
	({ startWord, endWord, startCharInWord, endCharInWord }) as Pick<
		Highlight,
		"startWord" | "endWord" | "startCharInWord" | "endCharInWord"
	>;

const row = (id: string, over: Partial<Highlight> = {}): Highlight =>
	({
		id,
		bookId: "b1",
		...at(1, 2),
		color: "yellow",
		note: null,
		text: null,
		createdAt: 1,
		updatedAt: 1,
		...over,
	}) as Highlight;

describe("highlightTextFrom", () => {
	it("takes whole words through the end word", () => {
		expect(highlightTextFrom(index, at(1, 2))).toBe("quick brown");
		expect(highlightTextFrom(index, at(4, 4))).toBe("jumps.");
	});

	it("honours characters within the first and last word", () => {
		expect(highlightTextFrom(index, at(1, 2, 2, 3))).toBe("ick bro");
	});

	it("is null past the book's end", () => {
		expect(highlightTextFrom(index, at(9, 9))).toBeNull();
	});
});

describe("fillMissingHighlightTexts", () => {
	beforeEach(() => {
		db.loadBookWordIndex.mockReset().mockResolvedValue(index);
		db.updateHighlight.mockReset().mockResolvedValue(undefined);
	});

	it("fills only rows without text, keeping their updatedAt, and tries each once", async () => {
		const rows = [row("h1"), row("h2", { text: "kept" })];
		expect(await fillMissingHighlightTexts(rows)).toBe(1);
		expect(db.updateHighlight).toHaveBeenCalledWith("h1", { text: "quick brown" });
		expect(db.updateHighlight).toHaveBeenCalledTimes(1);
		expect(await fillMissingHighlightTexts(rows)).toBe(0);
		expect(db.loadBookWordIndex).toHaveBeenCalledTimes(1);
	});

	it("skips a book whose content can't load", async () => {
		db.loadBookWordIndex.mockRejectedValue(new Error("gone"));
		expect(await fillMissingHighlightTexts([row("h3")])).toBe(0);
		expect(db.updateHighlight).not.toHaveBeenCalled();
	});
});
