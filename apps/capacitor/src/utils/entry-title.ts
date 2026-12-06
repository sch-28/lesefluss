const LEADING_NUMBER = /^(#?)(\d+)(?:\.\d+)?(?:\s*[.:)\-–—_]\s*|\s+)(?=\S)/;

function withoutOrderNumber(title: string, position: number | null): string {
	const match = LEADING_NUMBER.exec(title);
	if (!match) return title;
	const [prefix, hash, digits] = match;
	const isOrderNumber =
		hash === "#" || (digits.length > 1 && digits.startsWith("0")) || Number(digits) === position;
	return isOrderNumber ? title.slice(prefix.length) : title;
}

/**
 * An entry's title without the order number its file name led with ("001. Title",
 * "030 - Title", "#12 Title"). Only a number that reads as an order number goes:
 * one with a "#", a leading zero, or the entry's own position, so "2001: A Space
 * Odyssey" keeps its year. `badge` is the number the cover shows; without one the
 * title keeps its own. The stored title never changes.
 */
export function entryTitle(title: string, badge: number | null): string {
	return badge === null ? title : withoutOrderNumber(title, badge);
}

/**
 * A book's title outside its collection (library, search, reader): a file from
 * the user's storage loses the order number its name led with, as long as it
 * reads as one without a position ("#12", "027."); other titles stay as stored.
 */
export function bookTitle(book: { title: string; sourceConnectorId?: string | null }): string {
	return book.sourceConnectorId ? withoutOrderNumber(book.title, null) : book.title;
}
