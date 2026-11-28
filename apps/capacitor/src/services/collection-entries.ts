import { normalizeSeriesKey } from "@lesefluss/core";
import { log } from "../utils/log";
import { queries } from "./db/queries";
import type { EntryLink, EntryLinkBook } from "./db/queries/collection-entries";
import type { Collection, CollectionBook, CollectionEntry } from "./db/schema";
import { serverNow } from "./sync/server-clock";

/**
 * Which entries a book in the library now takes the place of. A book matches
 * by `sourceSha256`, else by series key and number: the entry's own, or in a
 * series collection its place. Among several matches the oldest book wins, so
 * every device picks the same one. A book the user took out of the collection
 * after the entry was made is a dismissal: the entry goes, the book stays out.
 * Keyed on `createdAt`, so reordering an entry never revives a dismissed book.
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
		const book = matchingBook(entry, collection, matches);
		if (!book) continue;
		const key = `${entry.collectionId}\u0000${book.id}`;
		const membership = member.get(key);
		const alreadyIn = joined.has(key) || (membership !== undefined && !membership.deleted);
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
	bySeries: Map<string, EntryLinkBook>;
};

/** The oldest book per fingerprint and per (series key, number); the first one set wins. */
function indexBooks(books: readonly EntryLinkBook[]): BookIndex {
	const oldestFirst = [...books].sort((a, b) => a.addedAt - b.addedAt || a.id.localeCompare(b.id));
	const bySha = new Map<string, EntryLinkBook>();
	const bySeries = new Map<string, EntryLinkBook>();
	for (const book of oldestFirst) {
		if (book.sourceSha256 && !bySha.has(book.sourceSha256)) bySha.set(book.sourceSha256, book);
		const key = normalizeSeriesKey(book.seriesName);
		if (!key || book.seriesIndex === null) continue;
		const seriesKey = `${key}\u0000${book.seriesIndex}`;
		if (!bySeries.has(seriesKey)) bySeries.set(seriesKey, book);
	}
	return { bySha, bySeries };
}

function matchingBook(
	entry: CollectionEntry,
	collection: Collection,
	index: BookIndex,
): EntryLinkBook | undefined {
	const same = entry.sourceSha256 ? index.bySha.get(entry.sourceSha256) : undefined;
	if (same) return same;
	const key = normalizeSeriesKey(entry.bookSeriesName ?? collection.seriesKey);
	const number = entry.bookSeriesNumber ?? (collection.seriesKey ? entry.seriesIndex : null);
	if (!key || number === null) return undefined;
	return index.bySeries.get(`${key}\u0000${number}`);
}

/** Links what `planEntryLinks` finds; the number of entries resolved. */
export async function linkCollectionEntries(): Promise<number> {
	const links = planEntryLinks(await queries.getEntryLinkRows());
	if (links.length === 0) return 0;
	await queries.applyEntryLinks(links, serverNow());
	log("db", `collection entries: ${links.length} linked`);
	return links.length;
}
