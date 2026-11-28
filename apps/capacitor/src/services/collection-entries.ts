import { normalizeSeriesKey, volumesAgree } from "@lesefluss/core";
import { log } from "../utils/log";
import { queries } from "./db/queries";
import type { EntryLink, EntryLinkBook } from "./db/queries/collection-entries";
import type { Collection, CollectionBook, CollectionEntry } from "./db/schema";
import { serverNow } from "./sync/server-clock";

/**
 * Which entries a book in the library now takes the place of. A book matches
 * by `sourceSha256`, else by series key and number: the entry's own, or in a
 * series collection its place. When entry and book both name a volume they
 * must agree. Among several matches a book of the entry's own volume wins, then
 * the oldest, so every device picks the same one; by series, a book another
 * entry of the collection took leaves this entry missing. A book the user took out of the
 * collection after the entry was made is a dismissal: the entry goes, the book
 * stays out. Keyed on `createdAt`, so reordering an entry never revives a
 * dismissed book.
 */
export function planEntryLinks(input: {
	entries: readonly CollectionEntry[];
	collections: readonly Collection[];
	memberships: readonly CollectionBook[];
	books: readonly EntryLinkBook[];
}): EntryLink[] {
	const live = new Map(input.collections.filter((c) => !c.deleted).map((c) => [c.id, c]));
	const member = new Map(input.memberships.map((m) => [`${m.collectionId}\u0000${m.bookId}`, m]));
	const matches = indexBooks(input.books);
	const links: EntryLink[] = [];
	const joined = new Set<string>();
	for (const entry of input.entries) {
		if (entry.deleted) continue;
		const collection = live.get(entry.collectionId);
		if (!collection) continue;
		const match = matchingBook(entry, collection, matches, (book) =>
			joined.has(`${entry.collectionId}\u0000${book.id}`),
		);
		if (!match) continue;
		const { book, exact } = match;
		const key = `${entry.collectionId}\u0000${book.id}`;
		const membership = member.get(key);
		const alreadyIn = joined.has(key) || (membership !== undefined && !membership.deleted);
		// Another volume's entry may have brought this book in on an earlier pass.
		if (alreadyIn && !exact) continue;
		const dismissed = membership?.deleted === true && membership.updatedAt > entry.createdAt;
		links.push({
			entryId: entry.id,
			collectionId: entry.collectionId,
			bookId: book.id,
			join: !alreadyIn && !dismissed,
			seriesIndex: entry.seriesIndex ?? (collection.seriesKey ? book.seriesIndex : null),
			position: entry.position,
		});
		joined.add(key);
	}
	return links;
}

type BookIndex = {
	bySha: Map<string, EntryLinkBook>;
	/** Oldest first per (series key, number). */
	bySeries: Map<string, EntryLinkBook[]>;
};

function indexBooks(books: readonly EntryLinkBook[]): BookIndex {
	const oldestFirst = [...books].sort((a, b) => a.addedAt - b.addedAt || a.id.localeCompare(b.id));
	const bySha = new Map<string, EntryLinkBook>();
	const bySeries = new Map<string, EntryLinkBook[]>();
	for (const book of oldestFirst) {
		if (book.sourceSha256 && !bySha.has(book.sourceSha256)) bySha.set(book.sourceSha256, book);
		const key = normalizeSeriesKey(book.seriesName);
		if (!key || book.seriesIndex === null) continue;
		const seriesKey = `${key}\u0000${book.seriesIndex}`;
		const list = bySeries.get(seriesKey);
		if (list) list.push(book);
		else bySeries.set(seriesKey, [book]);
	}
	return { bySha, bySeries };
}

/** `exact`: the same file, the entry's own volume, or an entry naming none. */
function matchingBook(
	entry: CollectionEntry,
	collection: Collection,
	index: BookIndex,
	taken: (book: EntryLinkBook) => boolean,
): { book: EntryLinkBook; exact: boolean } | undefined {
	const same = entry.sourceSha256 ? index.bySha.get(entry.sourceSha256) : undefined;
	if (same) return { book: same, exact: true };
	const key = normalizeSeriesKey(entry.bookSeriesName ?? collection.seriesKey);
	const number = entry.bookSeriesNumber ?? (collection.seriesKey ? entry.seriesIndex : null);
	if (!key || number === null) return undefined;
	const volume = normalizeSeriesKey(entry.bookSeriesVolume);
	const candidates = (index.bySeries.get(`${key}\u0000${number}`) ?? []).filter((book) =>
		volumesAgree(volume, book.seriesVolume),
	);
	const isExact = (book: EntryLinkBook) =>
		volume === null || normalizeSeriesKey(book.seriesVolume) === volume;
	const book = [...candidates.filter(isExact), ...candidates.filter((b) => !isExact(b))].find(
		(b) => !taken(b),
	);
	return book && { book, exact: isExact(book) };
}

/** Links what `planEntryLinks` finds; the number of entries resolved. */
export async function linkCollectionEntries(): Promise<number> {
	const links = planEntryLinks(await queries.getEntryLinkRows());
	if (links.length === 0) return 0;
	await queries.applyEntryLinks(links, serverNow());
	log("db", `collection entries: ${links.length} linked`);
	return links.length;
}
