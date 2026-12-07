import type { Book } from "../db/schema";
import { isPageBook, pageCountOf, pageIndexAt, pageLabel } from "../page-books";

type Row = Record<string, unknown> & { bookId?: unknown };

/**
 * A page book's rows name their places "Page N of M" beside the raw positions,
 * which stay because a restore reads them.
 */
export function pageLabeller(books: readonly Book[]) {
	const counts = new Map(books.filter(isPageBook).map((b) => [b.id, pageCountOf(b)]));
	const labelOf = (bookId: unknown, position: unknown) => {
		const count = typeof bookId === "string" ? counts.get(bookId) : undefined;
		return count === undefined || typeof position !== "number"
			? undefined
			: pageLabel(pageIndexAt(position, count), count);
	};
	const withPages = <T extends Row>(row: T, fields: Record<string, string>): T => {
		const labels: Record<string, string> = {};
		for (const [field, key] of Object.entries(fields)) {
			const label = labelOf(row.bookId, row[field]);
			if (label) labels[key] = label;
		}
		return Object.keys(labels).length ? { ...row, ...labels } : row;
	};
	return {
		book: <T extends Row>(row: T, book: Book) =>
			counts.has(book.id) ? { ...row, page: labelOf(book.id, book.wordPosition) } : row,
		bookmark: <T extends Row>(row: T) => withPages(row, { word: "page" }),
		session: <T extends Row>(row: T) =>
			withPages(row, { startWord: "startPage", endWord: "endPage", furthestWord: "furthestPage" }),
	};
}
