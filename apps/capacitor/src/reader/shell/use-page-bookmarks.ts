import { wordPos } from "@lesefluss/core";
import { useCallback, useMemo } from "react";
import type { BookmarkRow } from "@/pages/reader/bookmark-list";
import { lastAtOrBefore } from "@/pages/reader/use-reader-bookmarks";
import { queryHooks } from "@/services/db/hooks";
import type { Bookmark } from "@/services/db/schema";
import { POSITIONS_PER_PAGE } from "../pages/page-source";

const NO_BOOKMARKS: Bookmark[] = [];

/** The positions of one page, the range a page bookmark is found in. */
export function pageSpan(page: number): PageSpan {
	const from = page * POSITIONS_PER_PAGE;
	return { from, to: from + POSITIONS_PER_PAGE - 1 };
}

export type PageSpan = { from: number; to: number };

export type PageBookmarks = {
	rows: BookmarkRow[];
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
 * in the shown page's `span`. A bookmark marks a page at its top, so the ribbon is
 * filled on any page that holds one. Never saves the reading position.
 */
export function usePageBookmarks(
	bookId: string,
	span: PageSpan | null,
	rowsOf: (bookmarks: readonly Bookmark[]) => BookmarkRow[],
): PageBookmarks {
	const { data: bookmarks = NO_BOOKMARKS } = queryHooks.useBookmarks(bookId);
	const { mutate: toggleOnScreen } = queryHooks.useToggleBookmark();
	const { mutate: rename } = queryHooks.useRenameBookmark();
	const { mutate: remove } = queryHooks.useDeleteBookmark();
	const from = span?.from ?? null;
	const to = span?.to ?? null;
	const toggle = useCallback(() => {
		if (from !== null && to !== null)
			toggleOnScreen({ bookId, from: wordPos(from), to: wordPos(to) });
	}, [bookId, from, to, toggleOnScreen]);
	const rows = useMemo(() => rowsOf(bookmarks), [rowsOf, bookmarks]);
	return {
		rows,
		currentId: to === null ? null : (lastAtOrBefore(rows, to, (r) => r.word)?.id ?? null),
		isOnScreen: !!span && bookmarks.some((b) => b.word >= span.from && b.word <= span.to),
		toggle: from === null ? null : toggle,
		rename: (id, label) => rename({ id, bookId, label }),
		remove: (id) => remove({ id, bookId }),
	};
}
