import { useContext, useEffect, useMemo, useRef, useState } from "react";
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
import { CollectionNextCard, CollectionNextPage } from "./collection-next-offer";
import type { PageNav } from "./layout-views/pages";
import type { ReaderSession } from "./reader-session";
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

/** Whether the text view shows the book's last word; only watched while `isOn`. */
export function useIsAtBookEnd(
	view: LayoutView | null,
	session: ReaderSession | null,
	isOn: boolean,
): boolean {
	const [isAtEnd, setAtEnd] = useState(false);
	const controller = session?.controller;
	const wordCount = session?.renderer.model.wordChars.length ?? 0;
	useEffect(() => {
		if (!isOn || !view || !controller || wordCount === 0) {
			setAtEnd(false);
			return;
		}
		const check = () => setAtEnd((view.api.visibleWords()?.last ?? -1) >= wordCount - 1);
		check();
		const stopMoves = view.onMoved(check);
		const stopSaves = controller.subscribe(check);
		return () => {
			stopMoves();
			stopSaves();
		};
	}, [isOn, view, controller, wordCount]);
	return isAtEnd;
}

/** The text view's offer: a card once the book's last word shows, while the text does. */
export function useTextEndOffer(
	book: Book,
	view: LayoutView | null,
	session: ReaderSession | null,
	isTextShown: boolean,
) {
	const offer = useCollectionNext(book);
	const isAtEnd = useIsAtBookEnd(view, session, isTextShown && offer !== null);
	return offer && isTextShown ? <CollectionNextCard offer={offer} isShown={isAtEnd} /> : null;
}

/**
 * A page view's offer: `pastEnd` for the view to open the page after the last
 * one, and `ui`, that page or, on the scroll strip's last page, a card.
 */
export function usePageEndOffer(book: Book, view: PageNav | null) {
	const offer = useCollectionNext(book);
	const isOfferedRef = useRef(false);
	isOfferedRef.current = offer !== null;
	const viewRef = useRef(view);
	viewRef.current = view;
	// Keyed by the view it opened in, so a layout switch or re-attach never shows a stale page.
	const [pastEndOf, setPastEndOf] = useState<PageNav | null>(null);
	const pastEnd = useMemo(
		() => ({
			isOffered: () => isOfferedRef.current,
			onChange: (isOn: boolean) => setPastEndOf(isOn ? viewRef.current : null),
		}),
		[],
	);
	const ui = (isStripEnd: boolean) => {
		if (!offer) return null;
		if (isStripEnd) return <CollectionNextCard offer={offer} isShown />;
		return view && pastEndOf === view ? (
			<CollectionNextPage offer={offer} onBack={() => view.step(-1)} />
		) : null;
	};
	return { pastEnd, ui };
}
