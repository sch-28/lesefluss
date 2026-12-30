import { queryHooks } from "@/services/db/hooks";
import type { Book, Highlight } from "@/services/db/schema";
import { sourceFormatOf } from "@/services/page-books";
import type { PageNav } from "./layout-views/pages";
import type { BookOutline } from "./outline";

const NONE: Highlight[] = [];

/** A PDF's highlights, made in either view; a comic has none. */
function usePdfHighlights(book: Book): Highlight[] {
	const isPdf = sourceFormatOf(book) === "pdf";
	const { data } = queryHooks.useHighlights(isPdf ? book.id : "");
	return (isPdf && data) || NONE;
}

/** Whether a book shown as pages has anything for its notes sheet to list. */
export function useHasPageSheet(
	book: Book,
	outline: BookOutline,
	bookmarks: readonly unknown[],
	drawnPages: readonly unknown[],
): boolean {
	const lists = [
		usePdfHighlights(book),
		outline.chapters,
		outline.blockStarts,
		bookmarks,
		drawnPages,
	];
	return lists.some((list) => list.length > 0);
}

/** The notes sheet's Highlights tab on a PDF's pages: a highlight browses to its page as a chapter does. */
export function usePageHighlightsTab(book: Book, view: PageNav) {
	return {
		highlights: usePdfHighlights(book),
		onJumpHighlight: (highlight: Highlight) => view.api.goToWord(highlight.startWord),
		hasWords: sourceFormatOf(book) === "pdf" && book.wordCount > 0,
		hasGlossary: false,
	};
}
