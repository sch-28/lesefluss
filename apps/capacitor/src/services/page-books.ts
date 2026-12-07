import { POSITIONS_PER_PAGE } from "@lesefluss/core";
import { extensionOf } from "./connectors/formats";

/** A book read as its pages, with no text: the reader opens it without loading content. */
export const isPageBook = (book: { positionUnit?: string | null }) => book.positionUnit === "page";

/**
 * A sitting read in pages: any of a page book's, or one of a text PDF read as Pages,
 * which counts no words and has no speed (LESE-300).
 */
export const isReadInPages = (
	book: { positionUnit?: string | null; fileFormat?: string | null },
	sitting: { mode: string; wordsRead: number; wpmAvg: number | null },
) =>
	isPageBook(book) ||
	(book.fileFormat === "pdf" &&
		sitting.mode === "page" &&
		sitting.wordsRead === 0 &&
		sitting.wpmAvg === null);

type FormatFields = {
	positionUnit?: string | null;
	fileFormat: string;
	originalFormat?: string | null;
	sourcePath?: string | null;
	copyPath?: string | null;
};

const PAGE_FILE_FORMATS: ReadonlySet<string> = new Set(["pdf", "cbz", "cbr"]);

/** A book streamed from storage never kept its original, so only its path names the format. */
const pathFormatOf = (path: string | null | undefined) => {
	const ext = path ? extensionOf(path) : "";
	return PAGE_FILE_FORMATS.has(ext) ? ext : null;
};

/** The file the book came from: a synced page book's fileFormat is the "txt" of its empty text row. */
export const sourceFormatOf = (book: FormatFields) => {
	if (!isPageBook(book)) return book.fileFormat;
	if (book.originalFormat) return book.originalFormat;
	if (book.fileFormat !== "txt") return book.fileFormat;
	return pathFormatOf(book.copyPath ?? book.sourcePath) ?? book.fileFormat;
};

export const shownFormatOf = (book: FormatFields) => sourceFormatOf(book).toUpperCase();

/** Only a book with words can open as text, in RSVP or in read aloud. */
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
