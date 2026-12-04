import type { Chapter } from "@/services/db/schema";
import type { PageMap } from "@/services/page-maps/build";
import type { BookOutline } from "../outline";

/**
 * A PDF's pages over its words, for the chrome: its progress counts words, its steps are the linked
 * pages, its contents the text's chapters and the bookmark rows `rowsOf` names by page. Without a
 * map no chapter has a page to show.
 */
export function outlineOfLinkedPdf(
	wordCount: number,
	map: PageMap | null,
	chapters: Chapter[],
	rowsOf: BookOutline["rowsOf"],
): BookOutline {
	return {
		wordCount,
		chapters: map ? chapters : [],
		blockStarts: (map?.starts ?? []).filter((start) => start !== null),
		rowsOf,
		searchable: null,
	};
}
