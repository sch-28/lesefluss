import type { Book } from "./db/schema";

/** A book read as its pages, with no text: the reader opens it without loading content. */
export const isPageBook = (book: Pick<Book, "positionUnit">) => book.positionUnit === "page";

/** Only a book with words can open in the classic reader, RSVP or read aloud. */
export const hasWords = (book: Pick<Book, "positionUnit">) => !isPageBook(book);
