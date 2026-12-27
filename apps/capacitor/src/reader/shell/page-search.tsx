import type { WordIndex } from "@lesefluss/core";
import { useCallback, useMemo, useState } from "react";
import type { Command } from "@/commands/registry";
import SearchModal, { type SearchModalProps } from "@/pages/reader/search-modal";
import { queryHooks } from "@/services/db/hooks";
import type { Book, Highlight } from "@/services/db/schema";
import type { PageMap } from "@/services/page-maps/build";
import type { PageSearchHits } from "../pages/page-search-hits";
import type { PositionController } from "../position/types";
import type { PageNav } from "./layout-views/pages";
import { SearchHitBar } from "./search-hit-bar";
import { wordHolding } from "./search-hits";
import { type SearchHitNav, useSearchHits } from "./use-search-hits";
import { CLOSED, type useSheets } from "./use-sheets";

export const NO_TEXT = "This book has no searchable text";
const NOT_LINKED = "Search finds words here once the pages are linked to the book's text";
const LOADING = "Loading the book's text…";
const NONE: Highlight[] = [];

type Sheets = ReturnType<typeof useSheets>;
type Searchable = { text: string; wordChars: Int32Array };

/** What a PDF shown as pages searches: the book's words once a page links to them, or why not yet. */
export type PageSearchSource = { index: WordIndex | null; status: string | null };

export function usePdfSearch(
	book: Book,
	index: WordIndex | null,
	map: PageMap | null | undefined,
): PageSearchSource {
	const isLinked = map?.starts.some((start) => start !== null) ?? false;
	const status = book.wordCount <= 0 ? NO_TEXT : !isLinked ? NOT_LINKED : index ? null : LOADING;
	return { index: status ? null : index, status };
}

/** The first word on `page` or after it; pages rise with the words. */
function firstWordOn(page: number, wordCount: number, pageOf: (word: number) => number): number {
	let low = 0;
	let high = wordCount;
	while (low < high) {
		const mid = (low + high) >> 1;
		if (pageOf(mid) < page) low = mid + 1;
		else high = mid;
	}
	return low;
}

const pagePlace = (page: number) => `Page ${page + 1}`;

/**
 * Search in a PDF shown as pages: its sheet lists the hits by page, each one opened or stepped to
 * is a jump that saves nothing until Read here, and the hits are marked over their words.
 */
export function usePageSearch(
	source: PageSearchSource | null,
	on: {
		book: Book;
		view: PageNav | null;
		page: number;
		pageOf: (word: number) => number;
		sheets: Sheets;
	},
	controller: PositionController,
) {
	const { book, view, page, pageOf, sheets } = on;
	const [hasOpened, setOpened] = useState(false);
	if (sheets.sheets.search && !hasOpened) setOpened(true);
	const index = source?.index ?? null;
	// A book-length table of each word's character offset: built at the first search, not at open.
	const searchable = useMemo<Searchable | null>(() => {
		if (!index || !hasOpened) return null;
		const wordChars = new Int32Array(index.wordCount);
		for (let w = 0; w < wordChars.length; w++) wordChars[w] = index.charOf(w);
		return { text: index.text, wordChars };
	}, [index, hasOpened]);
	const goToWord = useCallback((word: number) => view?.api.goToWord(word), [view]);
	const nav = useSearchHits(goToWord, null, searchable, controller);
	const shown = nav.hits;
	const hits = useMemo<PageSearchHits | null>(
		() => shown && { spans: shown.spans, marks: shown.marks, current: shown.index },
		[shown],
	);
	const wordChars = searchable?.wordChars;
	const placeOf = useMemo(
		() =>
			wordChars
				? {
						char: (offset: number) => pagePlace(pageOf(wordHolding(wordChars, offset))),
						word: (word: number) => pagePlace(pageOf(word)),
					}
				: null,
		[wordChars, pageOf],
	);
	const fromChar = useMemo(
		() => (wordChars ? (wordChars[firstWordOn(page, wordChars.length, pageOf)] ?? 0) : 0),
		[wordChars, page, pageOf],
	);
	const isOn = !!source && !!view;
	const open = () => sheets.open("search");
	const isFree = () => !!view && !sheets.isAnyOpen;
	return {
		nav,
		hits,
		onSearch: isOn ? open : null,
		commands: isOn ? searchCommands(nav, open, isFree) : [],
		bar: <SearchHitBar nav={nav} />,
		sheet: source && view && (
			<PageSearchSheet
				book={book}
				searchable={searchable}
				status={source.status}
				isOpen={sheets.sheets.search}
				initialQuery={sheets.sheets.query}
				onClose={() => sheets.setSheets(CLOSED)}
				onJump={nav.start}
				onJumpWord={nav.jumpToWord}
				placeOf={placeOf}
				fromChar={fromChar}
			/>
		),
	};
}

/** "/" opens the search and Escape closes its hits, as on text. */
function searchCommands(nav: SearchHitNav, open: () => void, isFree: () => boolean): Command[] {
	return [
		{
			id: "reader.search",
			title: "Search in book",
			keywords: ["find"],
			scope: "reader",
			keys: ["/"],
			when: isFree,
			run: open,
		},
		{
			id: "reader.close-search",
			title: "Close search",
			scope: "reader",
			keys: ["Escape"],
			inControls: true,
			when: () => !!nav.hits && isFree(),
			run: nav.close,
		},
	];
}

function PageSearchSheet({
	book,
	searchable,
	status,
	...props
}: {
	book: Book;
	searchable: Searchable | null;
	status: string | null;
	isOpen: boolean;
	initialQuery?: string;
	onClose: () => void;
	onJump: (charOffset: number, query: string) => void;
	onJumpWord: (word: number) => void;
	placeOf: SearchModalProps["placeOf"];
	fromChar: number;
}) {
	const { data: highlights = NONE } = queryHooks.useHighlights(book.id);
	return (
		<SearchModal
			{...props}
			content={searchable?.text ?? ""}
			highlights={searchable ? highlights : NONE}
			wordCount={book.wordCount}
			status={status}
		/>
	);
}
