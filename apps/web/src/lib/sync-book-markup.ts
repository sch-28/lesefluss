import {
	BOOK_FORMAT_CAPABILITY,
	checkBookMarkup,
	type SyncBook,
	serializeBookMarkup,
} from "@lesefluss/core";

/**
 * Markup is taken only from a client that declares `book-format:v1`, only with
 * the content it belongs to, and only as `checkBookMarkup` leaves it. Markup
 * that fails the check is dropped rather than failing the push, which would
 * stop the account's whole sync; the book keeps its text.
 */
export function admitMarkup(books: SyncBook[], capabilities: ReadonlySet<string>): SyncBook[] {
	const capable = capabilities.has(BOOK_FORMAT_CAPABILITY);
	return books.map((book) => {
		if (book.markup === undefined) return book;
		if (!capable || book.markup === null || book.content == null || book.seriesId)
			return { ...book, markup: undefined };
		const checked = checkBookMarkup(parseJson(book.markup), book.content);
		if (!checked.ok) {
			console.warn(`sync: dropped markup of ${book.bookId}: ${checked.reason}`);
			return { ...book, markup: undefined };
		}
		return { ...book, markup: serializeBookMarkup(checked.markup) };
	});
}

function parseJson(json: string): unknown {
	try {
		return JSON.parse(json);
	} catch {
		return null;
	}
}
