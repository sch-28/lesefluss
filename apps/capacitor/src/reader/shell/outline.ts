import type { BookmarkRow } from "@/pages/reader/bookmark-list";
import type { Bookmark, Chapter } from "@/services/db/schema";
import type { BookModel } from "../model/book-model";
import { type PageSource, POSITIONS_PER_PAGE } from "../pages/page-source";
import { blockStartWords, bookmarkRows, chaptersOf } from "./book-outline";
import { pageBookmarkRows } from "./page-bookmark-rows";

/** What the chrome shows of a book, whatever its view: length, contents, block edges, bookmark rows. */
export type BookOutline = {
	wordCount: number;
	chapters: Chapter[];
	blockStarts: number[];
	rowsOf(bookmarks: readonly Bookmark[]): BookmarkRow[];
	/** The text search runs over; null for a book of pages. */
	searchable: Pick<BookModel, "text" | "wordChars"> | null;
};

export function outlineOfModel(model: BookModel): BookOutline {
	const chapters = chaptersOf(model);
	return {
		wordCount: model.wordChars.length,
		chapters,
		blockStarts: blockStartWords(model),
		rowsOf: (bookmarks) => bookmarkRows(bookmarks, chapters, model),
		searchable: model,
	};
}

export function outlineOfPages({ pageCount, outline }: PageSource): BookOutline {
	const at = (page: number) => page * POSITIONS_PER_PAGE;
	const chapters = outline.map(({ title, page }) => ({ title, startWord: at(page) }));
	return {
		wordCount: at(pageCount),
		chapters,
		blockStarts: Array.from({ length: pageCount }, (_, page) => at(page)),
		rowsOf: (bookmarks) => pageBookmarkRows(bookmarks, chapters, pageCount),
		searchable: null,
	};
}
