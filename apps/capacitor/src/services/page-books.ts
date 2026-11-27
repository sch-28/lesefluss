import { POSITIONS_PER_PAGE } from "@lesefluss/core";

/** A book read as its pages, with no text: the reader opens it without loading content. */
export const isPageBook = (book: { positionUnit?: string | null }) => book.positionUnit === "page";

/** Only a book with words can open in the classic reader, RSVP or read aloud. */
export const hasWords = (book: { positionUnit?: string | null }) => !isPageBook(book);

export const pageCountOf = (book: { wordCount: number }) =>
	Math.round(book.wordCount / POSITIONS_PER_PAGE);

/** The page a page position falls on, 0-based, never past the last page. */
export const pageIndexAt = (position: number, pageCount: number) =>
	Math.max(0, Math.min(Math.floor(position / POSITIONS_PER_PAGE), pageCount - 1));

/** The one spelling of a page's name, for screen readers and labels alike. */
export const pageLabel = (index: number, pageCount: number) => `Page ${index + 1} of ${pageCount}`;

/** "Page 12 of 200" for a page book's position, the one name every screen and export uses. */
export const pageProgressLabel = (book: { wordCount: number; wordPosition: number }) => {
	const count = pageCountOf(book);
	return pageLabel(pageIndexAt(book.wordPosition, count), count);
};
