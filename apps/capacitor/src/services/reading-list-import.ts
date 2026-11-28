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
 * A collection holds a book once, so a second entry with the same series and
 * number (another volume, or the issue listed twice) would vanish when that
 * book links. It keeps its place unlinked instead.
 */
function linkableOnce(entries: readonly ReadingListEntry[]) {
	const seen = new Set<string>();
	return entries.map((entry) => {
		const key =
			entry.number === null ? null : `${normalizeSeriesKey(entry.series)}\u0000${entry.number}`;
		const first = key !== null && !seen.has(key);
		if (key !== null) seen.add(key);
		return {
			title: entry.title,
			bookSeriesName: entry.series,
			bookSeriesNumber: first ? entry.number : null,
		};
	});
}
