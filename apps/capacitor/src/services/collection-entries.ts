import { normalizeSeriesKey, seriesCollectionId, volumesAgree } from "@lesefluss/core";
import { log } from "../utils/log";
import { queries } from "./db/queries";
import type { EntryLink, EntryLinkBook, SeriesPlace } from "./db/queries/collection-entries";
import type { Collection, CollectionBook, CollectionEntry } from "./db/schema";
import { serverNow } from "./sync/server-clock";

/**
 * Which entries a book in the library now takes the place of. A book matches
 * by `sourceSha256`, else by series key and number: the entry's own, or in a
 * series collection its place. A book's series are the ones it sits in, set in
 * Edit or formed from its file, else its file's series until that one forms; a
 * book taken out of its file's series no longer counts as in it. When entry and
 * book both name a volume they must agree. Among several matches a book of the entry's own volume wins, then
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
	seriesPlaces?: readonly SeriesPlace[];
}): EntryLink[] {
	const live = new Map(input.collections.filter((c) => !c.deleted).map((c) => [c.id, c]));
	const member = new Map(input.memberships.map((m) => [`${m.collectionId}\u0000${m.bookId}`, m]));
	const matches = indexBooks(input.books, input.seriesPlaces ?? []);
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

type SeriesMatch = { book: EntryLinkBook; volume: string | null };

type BookIndex = {
	bySha: Map<string, EntryLinkBook>;
	/** Oldest book first per (series key, number). */
	bySeries: Map<string, SeriesMatch[]>;
};

function seriesOf(
	book: EntryLinkBook,
	places: readonly SeriesPlace[],
): { key: string; number: number; volume: string | null }[] {
	const fileKey = normalizeSeriesKey(book.seriesName);
	const fileSeriesId = fileKey ? seriesCollectionId(fileKey) : null;
	const own = places.flatMap((place) => {
		const key = normalizeSeriesKey(place.seriesKey);
		if (place.deleted || !key || place.seriesIndex === null) return [];
		// The file's volume belongs to the file's series only.
		const volume = key === fileKey ? book.seriesVolume : null;
		return [{ key, number: place.seriesIndex, volume }];
	});
	const inFileSeries = places.some((place) => place.collectionId === fileSeriesId);
	if (fileKey && book.seriesIndex !== null && !inFileSeries)
		own.push({ key: fileKey, number: book.seriesIndex, volume: book.seriesVolume });
	return own;
}

function indexBooks(books: readonly EntryLinkBook[], places: readonly SeriesPlace[]): BookIndex {
	const oldestFirst = [...books].sort((a, b) => a.addedAt - b.addedAt || a.id.localeCompare(b.id));
	const placesOf = new Map<string, SeriesPlace[]>();
	for (const place of places) {
		const list = placesOf.get(place.bookId);
		if (list) list.push(place);
		else placesOf.set(place.bookId, [place]);
	}
	const bySha = new Map<string, EntryLinkBook>();
	const bySeries = new Map<string, SeriesMatch[]>();
	for (const book of oldestFirst) {
		if (book.sourceSha256 && !bySha.has(book.sourceSha256)) bySha.set(book.sourceSha256, book);
		for (const { key, number, volume } of seriesOf(book, placesOf.get(book.id) ?? [])) {
			const seriesKey = `${key}\u0000${number}`;
			const list = bySeries.get(seriesKey);
			if (list) list.push({ book, volume });
			else bySeries.set(seriesKey, [{ book, volume }]);
		}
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
	const candidates = (index.bySeries.get(`${key}\u0000${number}`) ?? []).filter((match) =>
		volumesAgree(volume, match.volume),
	);
	const isExact = (match: SeriesMatch) =>
		volume === null || normalizeSeriesKey(match.volume) === volume;
	const match = [...candidates.filter(isExact), ...candidates.filter((m) => !isExact(m))].find(
		(m) => !taken(m.book),
	);
	return match && { book: match.book, exact: isExact(match) };
}

/** Links what `planEntryLinks` finds; the number of entries resolved. */
export async function linkCollectionEntries(): Promise<number> {
	const links = planEntryLinks(await queries.getEntryLinkRows());
	if (links.length === 0) return 0;
	await queries.applyEntryLinks(links, serverNow());
	log("db", `collection entries: ${links.length} linked`);
	return links.length;
}
