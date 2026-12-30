import { wordPos } from "@lesefluss/core";
import { useMemo } from "react";
import type { BookmarkRow } from "@/pages/reader/bookmark-list";
import { lastAtOrBefore } from "@/pages/reader/use-reader-bookmarks";
import { queryHooks } from "@/services/db/hooks";
import type { Bookmark } from "@/services/db/schema";
import type { PageBookmark } from "../pages/page-menu-items";
import type { PageSpan } from "./page-span";

const NO_BOOKMARKS: Bookmark[] = [];

export type PageBookmarks = {
	rows: BookmarkRow[];
	/** Any page's bookmark; null for a page none can mark. */
	ofPage: (page: number) => PageBookmark | null;
	/** The bookmark the shown page is under. */
	currentId: string | null;
	isOnScreen: boolean;
	/** Null on a page no bookmark can mark (a PDF page not linked to its text). */
	toggle: (() => void) | null;
	rename: (id: string, label: string) => void;
	remove: (id: string) => void;
};

/**
 * The bookmarks of a book shown as pages: a page book's pages, or a text PDF's words
 * in a page's span. A bookmark marks a page at its top, so the ribbon is filled on any page
 * that holds one. Never saves the reading position.
 */
export function usePageBookmarks(
	bookId: string,
	spanOf: (page: number) => PageSpan | null,
	page: number,
	rowsOf: (bookmarks: readonly Bookmark[]) => BookmarkRow[],
): PageBookmarks {
	const { data: bookmarks = NO_BOOKMARKS } = queryHooks.useBookmarks(bookId);
	const { mutate: toggle } = queryHooks.useToggleBookmark();
	const { mutate: rename } = queryHooks.useRenameBookmark();
	const remove = queryHooks.useDeleteBookmark();
	const bookmarkIn = (span: PageSpan | null): PageBookmark | null =>
		span && {
			isOn: bookmarks.some((b) => b.word >= span.from && b.word <= span.to),
			toggle: () => toggle({ bookId, from: wordPos(span.from), to: wordPos(span.to) }),
		};
	const shownSpan = spanOf(page);
	const shown = bookmarkIn(shownSpan);
	const rows = useMemo(() => rowsOf(bookmarks), [rowsOf, bookmarks]);
	return {
		rows,
		currentId: shownSpan && (lastAtOrBefore(rows, shownSpan.to, (r) => r.word)?.id ?? null),
		ofPage: (index) => bookmarkIn(spanOf(index)),
		isOnScreen: !!shown?.isOn,
		toggle: shown?.toggle ?? null,
		rename: (id, label) => rename({ id, bookId, label }),
		remove: (id) => remove({ id, bookId }),
	};
}
