import { parseReadingList, type ReadingListEntry } from "@lesefluss/book-import/reading-list/cbl";
import { normalizeSeriesKey } from "@lesefluss/core";
import { queries } from "./db/queries";
import { scheduleCollectionReconcile } from "./series-collections";

export type ReadingListImport = {
	collectionId: string;
	name: string;
	total: number;
	/** Entries a book in the library took the place of right away. */
	inLibrary: number;
};

/**
 * Turn a .cbl file into a new ordered collection: one entry per issue in the
 * list's order, then every issue the library has takes its entry's place. The
 * whole file is checked before anything is written, so a refused file leaves
 * nothing behind. Throws a `ReadingListError` code for a refused file.
 */
export async function importReadingList(
	bytes: Uint8Array,
	fileName: string,
): Promise<ReadingListImport> {
	const list = parseReadingList(bytes, fileName, new DOMParser());
	const collection = await queries.createOrderedCollectionWithEntries(
		list.name,
		linkableOnce(list.entries),
	);
	await scheduleCollectionReconcile();
	const missing = (await queries.getCollectionEntries(collection.id)).length;
	return {
		collectionId: collection.id,
		name: collection.name,
		total: list.entries.length,
		inLibrary: list.entries.length - missing,
	};
}

/**
 * A collection holds a book once, so an issue listed twice would vanish when
 * its book links. The repeat keeps its place unlinked instead. An entry naming
 * no volume matches every volume, so it repeats any other entry of its series
 * and number, whichever comes first.
 */
function linkableOnce(entries: readonly ReadingListEntry[]) {
	const seen = new Set<string>();
	return entries.map((entry) => {
		const issue =
			entry.number === null ? null : `${normalizeSeriesKey(entry.series)}\u0000${entry.number}`;
		const volume = normalizeSeriesKey(entry.volume);
		const repeat =
			issue !== null &&
			(seen.has(`${issue}\u0000${volume}`) ||
				seen.has(`${issue}\u0000${null}`) ||
				(volume === null && seen.has(issue)));
		if (issue !== null) seen.add(issue).add(`${issue}\u0000${volume}`);
		return {
			title: entry.title,
			bookSeriesName: entry.series,
			bookSeriesNumber: issue !== null && !repeat ? entry.number : null,
			bookSeriesVolume: entry.volume,
		};
	});
}
