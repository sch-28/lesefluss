import type { Chapter } from "@/services/db/schema";
import { type PageMap, pageLocator } from "@/services/page-maps/build";
import type { PageAnchor } from "@/services/reader-view";
import { POSITIONS_PER_PAGE, pageOfPosition } from "../../pages/page-source";
import type { BookOutline } from "../outline";

/** How a page view's pages meet the book's positions. */
export type PagePositions = {
	pageCount: number;
	/** The page the position is on. */
	pageOf(position: number): number;
	/** The page's first position; null on a page not linked to the text, where the view saves nothing. */
	startOf(page: number): number | null;
};

/** A page book: its positions are the pages themselves. */
export const wholePages = (pageCount: number): PagePositions => ({
	pageCount,
	pageOf: pageOfPosition,
	startOf: (page) => page * POSITIONS_PER_PAGE,
});

/**
 * A PDF with text: its positions are the book's words, each page at the word it
 * starts with. Without a map no page is linked. A word before the first linked
 * page is on a page the map cannot name; the first page stands in.
 */
export function linkedPages(pageCount: number, map: PageMap | null): PagePositions {
	const locate = map ? pageLocator(map) : () => null;
	return {
		pageCount,
		pageOf: (word) => locate(word) ?? 0,
		startOf: (page) => map?.starts[page] ?? null,
	};
}

/** A page shown; `kept` is the controller's word when the controller showed this page for it. */
export type ShownPage = { page: number; position: number; isLinked: boolean; kept: number | null };

export function shownPage(
	{ pageOf, startOf }: PagePositions,
	page: number,
	sought: number | null,
	kept: number,
): ShownPage {
	const start = startOf(page);
	const isSought = sought !== null && start !== null && pageOf(sought) === page;
	return {
		page,
		position: isSought ? sought : (start ?? kept),
		isLinked: start !== null,
		kept: isSought ? sought : null,
	};
}

export type PagesViewOptions = {
	onShow: (shown: ShownPage) => void;
	/** The place the view keeps on an unlinked page, beside the saved word; null once back on a linked one. */
	onLocal?: (anchor: PageAnchor | null) => void;
	/** That place from the last visit, shown instead of the saved word's page while the word is the same. */
	resumeAt?: PageAnchor | null;
	/**
	 * A page after the last one, which a turn on past the last page opens while `isOffered` and any
	 * turn back or move closes. It is no position: nothing saves on it.
	 */
	pastEnd?: { isOffered: () => boolean; onChange: (isOn: boolean) => void };
};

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
