/** What a page view reads a book from; the page view core (LESE-262.1) backs it with the book's file. */
export type PageSource = {
	pageCount: number;
	/** The book's contents, each entry at its page, counted from 0. */
	outline: readonly { title: string; page: number }[];
};

/** A page book keeps one integer position, `page * POSITIONS_PER_PAGE + permille` (LESE-262 plan). */
export const POSITIONS_PER_PAGE = 1000;

export const pageOfPosition = (position: number) => Math.floor(position / POSITIONS_PER_PAGE);

/** A page book's source; until the page view core opens the book's file, a blank one as long as the book. */
export function pageSourceFor(book: { wordCount: number }): PageSource {
	return { pageCount: Math.max(1, Math.ceil(book.wordCount / POSITIONS_PER_PAGE)), outline: [] };
}
