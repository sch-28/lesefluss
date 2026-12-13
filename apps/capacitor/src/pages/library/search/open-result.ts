import type { SearchResult } from "@/services/search/library-search";

/**
 * What opening a hit does: a book at its saved place, a mark at its word, a text hit at
 * the word holding its char, a global glossary entry in its sheet.
 */
export type ResultTarget =
	| { kind: "reader"; bookId: string; at?: number; char?: number }
	| { kind: "glossary-sheet" };

export function resultTarget(result: SearchResult): ResultTarget {
	if (result.bookId === null) return { kind: "glossary-sheet" };
	if (result.char !== undefined)
		return { kind: "reader", bookId: result.bookId, char: result.char };
	if (result.word === null) return { kind: "reader", bookId: result.bookId };
	return { kind: "reader", bookId: result.bookId, at: result.word };
}

export function openLabel(result: SearchResult): string {
	const target = resultTarget(result);
	if (target.kind === "glossary-sheet") return "Edit entry";
	return target.at === undefined && target.char === undefined ? "Open book" : "Open here";
}
