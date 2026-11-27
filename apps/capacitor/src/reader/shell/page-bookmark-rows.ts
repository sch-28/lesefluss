import type { BookmarkRow } from "@/pages/reader/bookmark-list";
import { lastAtOrBefore } from "@/pages/reader/use-reader-bookmarks";
import type { Bookmark, Chapter } from "@/services/db/schema";
import { pageIndexAt, pageLabel } from "@/services/page-books";
import { POSITIONS_PER_PAGE } from "../pages/page-source";

/** A page book's bookmarks, each named by its page; a mark past the last page names the last. */
export function pageBookmarkRows(
	bookmarks: readonly Bookmark[],
	chapters: readonly Chapter[],
	pageCount: number,
): BookmarkRow[] {
	const total = pageCount * POSITIONS_PER_PAGE;
	return bookmarks.map((b) => ({
		id: b.id,
		word: b.word,
		label: b.label,
		createdAt: b.createdAt,
		chapterTitle: lastAtOrBefore(chapters, b.word, (ch) => ch.startWord)?.title ?? null,
		percent: total > 0 ? Math.min(100, Math.round((b.word / total) * 100)) : 0,
		firstLine: pageLabel(pageIndexAt(b.word, pageCount), pageCount),
	}));
}
