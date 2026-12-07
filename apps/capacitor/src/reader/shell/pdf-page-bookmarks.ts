import type { BookmarkRow } from "@/pages/reader/bookmark-list";
import { lastAtOrBefore } from "@/pages/reader/use-reader-bookmarks";
import type { Bookmark, Chapter } from "@/services/db/schema";
import { pageLabel } from "@/services/page-books";
import { type PageMap, pageLocator } from "@/services/page-maps/build";
import type { PageSpan } from "./use-page-bookmarks";

/** A text PDF page's bookmark words: from its first word to the next linked page's; null if unlinked. */
export function linkedPageSpan(
	map: PageMap | null,
	wordCount: number,
	page: number,
): PageSpan | null {
	const from = map?.starts[page];
	if (from == null) return null;
	const next = map?.starts.slice(page + 1).find((start) => start !== null) ?? wordCount;
	return { from, to: Math.max(from, next - 1) };
}

/** A text PDF's word bookmarks in its page view, each named by the page its word is on. */
export function linkedPdfRowsOf(
	map: PageMap | null,
	wordCount: number,
	chapters: readonly Chapter[],
): (bookmarks: readonly Bookmark[]) => BookmarkRow[] {
	if (!map) return () => [];
	const pageOf = pageLocator(map);
	return (bookmarks) =>
		bookmarks.map((b) => ({
			id: b.id,
			word: b.word,
			label: b.label,
			createdAt: b.createdAt,
			chapterTitle: lastAtOrBefore(chapters, b.word, (ch) => ch.startWord)?.title ?? null,
			percent: wordCount > 0 ? Math.min(100, Math.round((b.word / wordCount) * 100)) : 0,
			firstLine: pageLabel(pageOf(b.word) ?? 0, map.starts.length),
		}));
}
