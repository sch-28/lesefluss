import type { BookmarkRow } from "@/pages/reader/bookmark-list";
import { lastAtOrBefore } from "@/pages/reader/use-reader-bookmarks";
import type { Bookmark, Chapter } from "@/services/db/schema";
import { pageIndexAt, pageLabel } from "@/services/page-books";
import { POSITIONS_PER_PAGE } from "../pages/page-source";

/** A page book's bookmarks, each named by its page; a mark past the last page, left by a longer file, is kept but not listed. */
export function pageBookmarkRows(
	bookmarks: readonly Bookmark[],
	chapters: readonly Chapter[],
	pageCount: number,
): BookmarkRow[] {
	const total = pageCount * POSITIONS_PER_PAGE;
	const shown = bookmarks.filter((b) => total === 0 || b.word < total);
	return shown.map((b) => ({
		id: b.id,
		word: b.word,
		label: b.label,
		createdAt: b.createdAt,
		chapterTitle: lastAtOrBefore(chapters, b.word, (ch) => ch.startWord)?.title ?? null,
		percent: total > 0 ? Math.min(100, Math.round((b.word / total) * 100)) : 0,
		firstLine: pageLabel(pageIndexAt(b.word, pageCount), pageCount),
	}));
}
