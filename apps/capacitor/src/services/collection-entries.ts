import { isStartYear, normalizeSeriesKey, seriesCollectionId } from "@lesefluss/core";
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
 * book both name a volume they must agree; a start year and a "Vol. N" ordinal
 * cannot be compared, so the other convention links only when its candidates
 * hold one volume, or the list's year picks one. Among several matches a book
 * of the entry's own volume wins, then the oldest, so every device picks the same one; by series, a book another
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
		const match = matchingBook(
			entry,
			collection,
			matches,
			(book) => joined.has(`${entry.collectionId}\u0000${book.id}`),
			yearOfTitle(entry.title),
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

/** A pasted list keeps an issue's year in its title: "Avengers Vol. 5 #1 (2013)". */
const yearOfTitle = (title: string): number | null => {
	const year = /#\S+ \((\d{4})\)$/.exec(title)?.[1];
	return year ? Number(year) : null;
};

/**
 * The one volume of `volumes` (other-convention volumes of one issue's books)
 * an entry can mean: the latest start year up to the list's year, else the
 * only volume there is. A list's release year may run a year ahead of the
 * cover-dated start year, so a start the year after the list's is trusted
 * only when no other volume could be meant.
 */
function decidedVolume(volumes: readonly string[], year: number | null): string | null {
	const distinct = [...new Set(volumes)];
	if (year !== null && distinct.length > 0 && distinct.every(isStartYear)) {
		const started = distinct.filter((volume) => Number(volume) <= year + 1);
		if (started.length === 0) return null;
		const latest = started.reduce((a, b) => (Number(a) > Number(b) ? a : b));
		return Number(latest) > year && started.length > 1 ? null : latest;
	}
	return distinct.length === 1 ? distinct[0] : null;
}

/** `exact`: the same file, the entry's own volume, or an entry naming none. */
function matchingBook(
	entry: CollectionEntry,
	collection: Collection,
	index: BookIndex,
	taken: (book: EntryLinkBook) => boolean,
	year: number | null,
): { book: EntryLinkBook; exact: boolean } | undefined {
	const same = entry.sourceSha256 ? index.bySha.get(entry.sourceSha256) : undefined;
	if (same) return { book: same, exact: true };
	const key = normalizeSeriesKey(entry.bookSeriesName ?? collection.seriesKey);
	const number = entry.bookSeriesNumber ?? (collection.seriesKey ? entry.seriesIndex : null);
	if (!key || number === null) return undefined;
	const volume = normalizeSeriesKey(entry.bookSeriesVolume);
	const all = (index.bySeries.get(`${key}\u0000${number}`) ?? []).map((match) => ({
		...match,
		volume: normalizeSeriesKey(match.volume),
	}));
	let exact: SeriesMatch[];
	let loose: SeriesMatch[];
	if (volume === null) {
		const years = all.flatMap((m) =>
			m.volume !== null && isStartYear(m.volume) ? [m.volume] : [],
		);
		const decided = year === null ? null : decidedVolume(years, year);
		exact =
			year === null
				? all
				: all.filter((m) => m.volume === null || !isStartYear(m.volume) || m.volume === decided);
		loose = [];
	} else {
		const otherConvention = (m: SeriesMatch) =>
			m.volume !== null && isStartYear(m.volume) !== isStartYear(volume);
		const decided = decidedVolume(
			all.filter(otherConvention).map((m) => m.volume as string),
			isStartYear(volume) ? null : year,
		);
		exact = all.filter((m) => m.volume === volume);
		loose = all.filter((m) => m.volume === null || (otherConvention(m) && m.volume === decided));
	}
	const free = (m: SeriesMatch) => !taken(m.book);
	const exactMatch = exact.find(free);
	if (exactMatch) return { book: exactMatch.book, exact: true };
	const looseMatch = loose.find(free);
	return looseMatch && { book: looseMatch.book, exact: false };
}

/** Links what `planEntryLinks` finds; the number of entries resolved. */
export async function linkCollectionEntries(): Promise<number> {
	const links = planEntryLinks(await queries.getEntryLinkRows());
	if (links.length === 0) return 0;
	await queries.applyEntryLinks(links, serverNow());
	log("db", `collection entries: ${links.length} linked`);
	return links.length;
}
