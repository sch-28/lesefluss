import type { Book, ReadingSession } from "../../../services/db/schema";
import { isPageBook, isReadInPages, pageCountOf, pageIndexAt } from "../../../services/page-books";
import { usePdfPages } from "../../../services/page-maps/use-pdf-pages";
import { formatPercent } from "../../../utils/format-percent";

/** Where a sitting started and ended in its book: pages when it was read in pages, else percent. */
export function useSessionRange(book: Book | null, session: ReadingSession | null): string | null {
	const pdfPages = usePdfPages(book);
	const wordCount = book?.wordCount ?? 0;
	if (!book || !session || wordCount <= 0) return null;
	const pageOf = isPageBook(book)
		? (position: number) => pageIndexAt(position, pageCountOf(book))
		: pdfPages?.pageOf;
	if (isReadInPages(book, session) && pageOf) {
		return `Page ${pageOf(session.startWord) + 1} → Page ${pageOf(session.endWord) + 1}`;
	}
	return `${formatPercent((session.startWord / wordCount) * 100)} → ${formatPercent((session.endWord / wordCount) * 100)}`;
}
