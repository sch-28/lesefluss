import { wordPos } from "@lesefluss/core";
import { useCallback, useMemo } from "react";
import type { BookmarkRow } from "@/pages/reader/bookmark-list";
import { lastAtOrBefore } from "@/pages/reader/use-reader-bookmarks";
import { queryHooks } from "@/services/db/hooks";
import type { Bookmark } from "@/services/db/schema";
import { POSITIONS_PER_PAGE } from "../pages/page-source";

const NO_BOOKMARKS: Bookmark[] = [];

/** The positions of one page, the range a page bookmark is found in. */
export function pageSpan(page: number): { from: number; to: number } {
	const from = page * POSITIONS_PER_PAGE;
	return { from, to: from + POSITIONS_PER_PAGE - 1 };
}

export type PageBookmarks = {
	rows: BookmarkRow[];
	/** The bookmark the shown page is under. */
	currentId: string | null;
	isOnScreen: boolean;
	toggle: () => void;
	rename: (id: string, label: string) => void;
	remove: (id: string) => void;
};

/**
 * A page book's bookmarks, or null without `rowsOf` (a PDF shown as pages keeps
 * its bookmarks on its words). A bookmark marks a page at its top, so the ribbon
 * is filled on any page that holds one. Never saves the reading position.
 */
export function usePageBookmarks(
	bookId: string,
	page: number,
	rowsOf: ((bookmarks: readonly Bookmark[]) => BookmarkRow[]) | null,
): PageBookmarks | null {
	const { data: bookmarks = NO_BOOKMARKS } = queryHooks.useBookmarks(bookId);
	const { mutate: toggleOnScreen } = queryHooks.useToggleBookmark();
	const { mutate: rename } = queryHooks.useRenameBookmark();
	const { mutate: remove } = queryHooks.useDeleteBookmark();
	const { from, to } = pageSpan(page);
	const toggle = useCallback(
		() => toggleOnScreen({ bookId, from: wordPos(from), to: wordPos(to) }),
		[bookId, from, to, toggleOnScreen],
	);
	const rows = useMemo(() => rowsOf?.(bookmarks) ?? [], [rowsOf, bookmarks]);
	if (!rowsOf) return null;
	return {
		rows,
		currentId: lastAtOrBefore(rows, to, (r) => r.word)?.id ?? null,
		isOnScreen: bookmarks.some((b) => b.word >= from && b.word <= to),
		toggle,
		rename: (id, label) => rename({ id, bookId, label }),
		remove: (id) => remove({ id, bookId }),
	};
}
