import { type ReactNode, useContext, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
	collectionSlots,
	type NextInOrder,
	nextInOrder,
	orderedRows,
} from "@/pages/library/ordered-collection";
import { queryHooks } from "@/services/db/hooks";
import type { MembershipDetail } from "@/services/db/queries/collections";
import type { Book } from "@/services/db/schema";
import {
	ReaderCollectionContext,
	rememberCollection,
	rememberedCollection,
} from "@/services/reader-collection";
import type { PositionController } from "../position/types";
import { BookEndBlock, BookEndPage, BookEndTextPage } from "./book-end";
import { useBookEndEdits } from "./book-end-edits";
import { type BookFinish, useBookFinish } from "./book-finish";
import { useFinishOnLastPage } from "./finish-on-end";
import type { PagePositions } from "./layout-views/page-positions";
import type { PageNav } from "./layout-views/pages";
import type { LayoutView } from "./use-layout-view";

export type CollectionNext = {
	collection: MembershipDetail;
	/** The book's other ordered collections, to switch the offer to. */
	others: MembershipDetail[];
	next: NextInOrder;
	switchTo: (collectionId: string) => void;
};

/**
 * What the end of the book offers in the ordered collection it was opened from,
 * else the one it was last read in on this device, else its first. Null for a
 * serial's chapter, which moves on by itself, and for a book in no ordered collection.
 */
export function useCollectionNext(book: Book): CollectionNext | null {
	const openedFrom = useContext(ReaderCollectionContext);
	const [picked, setPicked] = useState(() => openedFrom ?? rememberedCollection(book.id));
	useEffect(() => {
		if (openedFrom) rememberCollection(book.id, openedFrom);
	}, [book.id, openedFrom]);
	const isSerial = book.seriesId != null;
	const { data: details } = queryHooks.useMembershipDetails();
	const ordered = useMemo(
		() => (isSerial ? [] : (details?.get(book.id) ?? []).filter((d) => d.ordered)),
		[details, book.id, isSerial],
	);
	const chosen = ordered.find((d) => d.collectionId === picked) ?? ordered[0] ?? null;
	const collectionId = chosen?.collectionId ?? null;
	const { data: members } = queryHooks.useCollectionMembers(collectionId);
	const { data: entries } = queryHooks.useCollectionEntries(collectionId);
	// The reader keeps no library observer: one would refetch every cover on each invalidation mid-read.
	const { data: library } = queryHooks.useBooks({ enabled: collectionId !== null });
	const isSeries = chosen?.isSeries ?? false;
	const next = useMemo(() => {
		if (!members || !entries || !library) return null;
		const booksById = new Map(library.books.map((b) => [b.id, b]));
		const rows = orderedRows(members, booksById, isSeries);
		return nextInOrder(collectionSlots(rows, entries, isSeries), book.id);
	}, [members, entries, library, isSeries, book.id]);
	if (!chosen || !next) return null;
	return {
		collection: chosen,
		others: ordered.filter((d) => d !== chosen),
		next,
		switchTo: (id) => {
			setPicked(id);
			rememberCollection(book.id, id);
		},
	};
}

/** Loads the end's figures with the book, so the end page shows them at once and never shifts when there are none. */
function useEndStatsEarly(book: Book) {
	queryHooks.useStatsBook(book.id, { silent: true });
}

/**
 * The text view's end, in the view's end slot: in scroll a block after the last line, in pages
 * the page after the last one. A serial's chapter has none; it moves on by itself. Being shown saves nothing.
 */
export function useTextEnd(
	book: Book,
	view: LayoutView | null,
	isTextShown: boolean,
	finish: BookFinish,
) {
	const offer = useCollectionNext(book);
	useEndStatsEarly(book);
	const edits = useBookEndEdits(book, finish);
	if (book.seriesId != null || !isTextShown || !view?.end) return null;
	const end = { book, finish, edits, offer };
	const content = view.pagesIn ? (
		<BookEndTextPage end={end} onBack={() => view.step(-1)} />
	) : (
		<BookEndBlock end={end} />
	);
	return createPortal(content, view.end);
}

/**
 * A page view's end: `pastEnd` for the view to open the page after the last
 * one, `ui` for that page, and `stripEnd`, the block after the scroll strip's last image.
 * `positions` is null while no page is linked to the book's place: then reading finishes nothing.
 * A page book in Page view passes `"pages"`, which finishes nothing on its last page; a text PDF's
 * Pages keep the default, as it stays a word book.
 */
export function usePageEnd(
	book: Book,
	view: PageNav | null,
	controller: PositionController | undefined,
	positions: PagePositions | null,
	shownAs: "strip" | "pages" = "strip",
) {
	const finish = useBookFinish(book.id, book.finishedAt, controller);
	useFinishOnLastPage(finish, controller, positions, shownAs);
	const offer = useCollectionNext(book);
	useEndStatsEarly(book);
	const viewRef = useRef(view);
	viewRef.current = view;
	// Keyed by the view it opened in, so a layout switch or re-attach never shows a stale page.
	const [pastEndOf, setPastEndOf] = useState<PageNav | null>(null);
	const pastEnd = useMemo(
		() => ({
			isOffered: () => true,
			onChange: (isOn: boolean) => setPastEndOf(isOn ? viewRef.current : null),
		}),
		[],
	);
	const edits = useBookEndEdits(book, finish);
	const end = { book, finish, edits, offer };
	const ui: ReactNode =
		view && pastEndOf === view ? <BookEndPage end={end} onBack={() => view.step(-1)} /> : null;
	return { pastEnd, ui, stripEnd: <BookEndBlock end={end} /> };
}
