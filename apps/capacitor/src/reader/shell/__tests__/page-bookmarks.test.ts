import { wordPos } from "@lesefluss/core";
import { describe, expect, it, vi } from "vitest";
import { dispatchCommandKey } from "@/commands/dispatcher";
import type { Bookmark } from "@/services/db/schema";
import type { PageMap } from "@/services/page-maps/build";
import { pageBookmarkCommand } from "../page-bookmark-command";
import { linkedPageSpan, linkedPdfRowsOf } from "../pdf-page-bookmarks";
import type { PageBookmarks } from "../use-page-bookmarks";

const MAP: PageMap = {
	starts: [0, 120, null, 300, 480],
	status: ["lead", "aligned", "unlinked", "aligned", "aligned"],
};

const mark = (id: string, word: number): Bookmark => ({
	id,
	bookId: "pdf",
	word: wordPos(word),
	label: null,
	deleted: false,
	createdAt: 1,
	updatedAt: 1,
});

const key = (k: string) => new KeyboardEvent("keydown", { key: k, cancelable: true });

const bookmarks = (toggle: (() => void) | null): PageBookmarks => ({
	rows: [],
	ofPage: () => null,
	currentId: null,
	isOnScreen: false,
	toggle,
	rename: () => {},
	remove: () => {},
});

describe("a text PDF's bookmarks in page view (LESE-280)", () => {
	it("find a page's bookmark on its words, up to the next linked page; an unlinked page has none", () => {
		expect(linkedPageSpan(MAP, 600, 0)).toEqual({ from: 0, to: 119 });
		expect(linkedPageSpan(MAP, 600, 1)).toEqual({ from: 120, to: 299 });
		expect(linkedPageSpan(MAP, 600, 2)).toBeNull();
		expect(linkedPageSpan(MAP, 600, 4)).toEqual({ from: 480, to: 599 });
		expect(linkedPageSpan(null, 600, 0)).toBeNull();
	});

	it("are listed by the page their word is on", () => {
		const rows = linkedPdfRowsOf(MAP, 600, [{ title: "One", startWord: 0 }])([
			mark("a", 130),
			mark("b", 480),
		]);
		expect(rows.map((r) => [r.firstLine, r.chapterTitle, r.percent])).toEqual([
			["Page 2 of 5", "One", 22],
			["Page 5 of 5", "One", 80],
		]);
		expect(linkedPdfRowsOf(null, 600, [])([mark("a", 130)])).toEqual([]);
	});
});

describe("B in page view (LESE-280)", () => {
	it("toggles the shown page's bookmark", () => {
		const toggle = vi.fn();
		expect(dispatchCommandKey(key("b"), [pageBookmarkCommand(bookmarks(toggle), () => true)])).toBe(
			true,
		);
		expect(toggle).toHaveBeenCalledOnce();
	});

	it("does nothing while a sheet holds the keys or on a page no bookmark can mark", () => {
		const toggle = vi.fn();
		expect(
			dispatchCommandKey(key("b"), [pageBookmarkCommand(bookmarks(toggle), () => false)]),
		).toBe(false);
		expect(dispatchCommandKey(key("b"), [pageBookmarkCommand(bookmarks(null), () => true)])).toBe(
			false,
		);
		expect(toggle).not.toHaveBeenCalled();
	});
});
