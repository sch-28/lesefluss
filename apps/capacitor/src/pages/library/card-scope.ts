import {
	type CollectionWithCount,
	isCardCollection,
	type MembershipDetail,
} from "../../services/db/queries/collections";
import { linkLabel } from "./book-collection-links";
import { bookCount } from "./bulk-summary";
import { buildCollectionCards, type LibraryItem } from "./sort-filter";

export type CardScope = {
	items: LibraryItem[];
	/** Books held back from the list because a card stands for them. */
	hiddenCount: number;
	cardCount: number;
	/** "In <collection> #N" per book inside a card, shown while the list is narrowed. */
	inCollection: ReadonlyMap<string, string>;
};

const NONE: ReadonlyMap<string, string> = new Map();

/**
 * The library root with card collections: unnarrowed, a card's books leave the list
 * and the card stands in. A search flattens the cards (their books show, labelled, and
 * a card shows when its name matches); a filter shows books only, since a card has no
 * tags, rating or status of its own to match.
 */
export function scopeCards(
	items: readonly LibraryItem[],
	collections: readonly CollectionWithCount[],
	memberships: ReadonlyMap<string, readonly MembershipDetail[]>,
	mode: { searching: boolean; filtering: boolean },
	now = Date.now(),
): CardScope {
	const cards = collections.filter((c) => isCardCollection(c) && !c.deleted);
	if (cards.length === 0)
		return { items: [...items], hiddenCount: 0, cardCount: 0, inCollection: NONE };
	const cardIds = new Set(cards.map((c) => c.id));
	const members = new Map<string, { item: LibraryItem; number: number | null }[]>();
	const inCollection = new Map<string, string>();
	const kept: LibraryItem[] = [];
	let hiddenCount = 0;
	for (const item of items) {
		const inCards =
			item.kind === "book"
				? (memberships.get(item.book.id) ?? []).filter((m) => cardIds.has(m.collectionId))
				: [];
		if (item.kind !== "book" || inCards.length === 0) {
			kept.push(item);
			continue;
		}
		for (const m of inCards) {
			const list = members.get(m.collectionId) ?? [];
			list.push({ item, number: m.number });
			members.set(m.collectionId, list);
		}
		inCollection.set(item.book.id, `In ${linkLabel(inCards[0])}`);
		if (mode.searching || mode.filtering) kept.push(item);
		else hiddenCount++;
	}
	const narrowed = mode.searching || mode.filtering;
	const cardItems = mode.filtering
		? []
		: buildCollectionCards(
				cards,
				new Map(
					[...members].map(([id, list]) => [
						id,
						inCollectionOrder(list).flatMap(({ item }) =>
							item.kind === "book" ? [item.book] : [],
						),
					]),
				),
				now,
			);
	return {
		items: [...kept, ...cardItems],
		hiddenCount,
		cardCount: cards.length,
		inCollection: narrowed ? inCollection : NONE,
	};
}

/** The collection page's order: numbered members by #N, the rest after them as the library sorts them. */
function inCollectionOrder<T extends { number: number | null }>(list: readonly T[]): T[] {
	return [...list].sort((a, b) =>
		a.number === b.number
			? 0
			: a.number === null
				? 1
				: b.number === null
					? -1
					: a.number - b.number,
	);
}

/** "44 books · 80 more inside 1 collection card": the list shows the first, cards hold the rest. */
export function cardHint(items: readonly LibraryItem[], hidden: number, cards: number): string {
	const shown = items.filter((i) => i.kind === "book").length;
	const inCards = `collection ${cards === 1 ? "card" : "cards"}`;
	if (shown === 0) return `${bookCount(hidden)} inside ${cards} ${inCards}`;
	return `${bookCount(shown)} · ${hidden} more inside ${cards} ${inCards}`;
}
