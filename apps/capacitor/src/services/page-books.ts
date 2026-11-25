import type { Book } from "./db/schema";

/** No importer writes it yet: scanned PDFs (LESE-262.7) give page books their real marker. */
export const PAGE_BOOK_FORMAT = "pages";

/** A book read as its pages, with no text: the reader opens it without loading content. */
export const isPageBook = (book: Pick<Book, "fileFormat">) => book.fileFormat === PAGE_BOOK_FORMAT;
