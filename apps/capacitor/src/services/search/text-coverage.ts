import { formatCount } from "@/utils/format-number";
import type { IndexCounts } from "./text-index-store";

/** "12 of 40 books", with a serial's chapters, each its own text, counted apart when there are any. */
export function searchableLine({ books, chapters }: IndexCounts): string {
	const line = `${formatCount(books.searchable)} of ${formatCount(books.total)} books`;
	if (chapters.total === 0) return line;
	return `${line}, ${formatCount(chapters.searchable)} of ${formatCount(chapters.total)} series chapters`;
}

export const isAllSearchable = ({ books, chapters }: IndexCounts) =>
	books.searchable >= books.total && chapters.searchable >= chapters.total;

/** Whether search finds words inside books yet, said plainly. */
export function searchableState(counts: IndexCounts, isBuilding: boolean): string {
	if (counts.books.total + counts.chapters.total === 0) return "No books to search yet";
	if (isAllSearchable(counts)) return "Search finds words inside all of them";
	const some = counts.books.searchable + counts.chapters.searchable > 0;
	if (!isBuilding) return some ? "Search finds words inside these so far" : "Not searchable yet";
	return some
		? "Search finds words inside these so far; the rest are indexed in the background"
		: "Not searchable yet; indexing in the background";
}
