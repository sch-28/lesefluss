import { useMemo } from "react";
import { queryHooks } from "@/services/db/hooks";
import type { Book, Chapter } from "@/services/db/schema";
import type { PageMap } from "@/services/page-maps/build";
import { outlineOfLinkedPdf } from "./layout-views/linked-pdf-outline";
import { linkedPdfRowsOf } from "./pdf-page-bookmarks";

const NO_CHAPTERS: Chapter[] = [];

/** A text PDF's contents over its pages: its chapters once its pages are linked to its words. */
export function useLinkedPdfOutline(book: Book, map: PageMap | null | undefined) {
	const { data: chapters = NO_CHAPTERS } = queryHooks.useStoredChapters(book.id, {
		enabled: !!map,
	});
	return useMemo(
		() =>
			outlineOfLinkedPdf(
				book.wordCount,
				map ?? null,
				chapters,
				linkedPdfRowsOf(map ?? null, book.wordCount, chapters),
			),
		[book.wordCount, map, chapters],
	);
}
