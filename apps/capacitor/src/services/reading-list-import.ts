import {
	parseReadingList,
	type ReadingList,
	type ReadingListEntry,
} from "@lesefluss/book-import/reading-list/cbl";
import {
	parseReadingOrderText,
	type ReadingOrderText,
} from "@lesefluss/book-import/reading-list/reading-order-text";
import { normalizeSeriesKey } from "@lesefluss/core";
import { AuthedFetchError, authedFetch } from "./authed-fetch";
import { queries } from "./db/queries";
import { scheduleCollectionReconcile } from "./series-collections";

export type ReadingListImport = {
	collectionId: string;
	name: string;
	/** Issues only: an event entry holds a place in the order but is no issue. */
	total: number;
	/** Entries a book in the library took the place of right away. */
	inLibrary: number;
};

/**
 * Turn a .cbl file into a new ordered collection. The whole file is checked
 * before anything is written, so a refused file leaves nothing behind. Throws
 * a `ReadingListError` code for a refused file.
 */
export async function importReadingList(
	bytes: Uint8Array,
	fileName: string,
): Promise<ReadingListImport> {
	return createReadingListCollection(readReadingListFile(bytes, fileName));
}

export function readReadingListFile(bytes: Uint8Array, fileName: string): ReadingList {
	return parseReadingList(bytes, fileName, new DOMParser());
}

/** Error codes the server answers for a reading-order page it won't or can't read. */
const READING_ORDER_URL_ERRORS = new Set([
	"HOST_NOT_ALLOWED",
	"FETCH_FAILED",
	"TIMEOUT",
	"TOO_LARGE",
	"NOT_HTML",
	"NO_READING_ORDER",
	"RATE_LIMITED",
]);

/**
 * Read a reading-order page through the server, which fetches only the sites
 * it allows. It answers the page's lines, parsed here like pasted text so both
 * share one preview. Throws `READING_ORDER_<code>` for a refused page.
 */
export async function fetchReadingOrderUrl(url: string): Promise<ReadingOrderText> {
	let res: Response;
	try {
		res = await authedFetch("/api/import/reading-order", {
			method: "POST",
			body: JSON.stringify({ url }),
		});
	} catch (err) {
		if (err instanceof AuthedFetchError) {
			const code =
				err.status === 429 ? "RATE_LIMITED" : (err.body as { error?: unknown } | null)?.error;
			if (typeof code === "string" && READING_ORDER_URL_ERRORS.has(code)) {
				throw new Error(`READING_ORDER_${code}`);
			}
		}
		throw err;
	}
	const page = (await res.json()) as { name: string; lines: string[] };
	return parseReadingOrderText(page.lines.join("\n"), page.name);
}

/**
 * Make a reading list a new ordered collection: one entry per issue in the
 * list's order, then every issue the library has takes its entry's place.
 */
export async function createReadingListCollection(
	list: Pick<ReadingList, "name" | "entries">,
): Promise<ReadingListImport> {
	const collection = await queries.createOrderedCollectionWithEntries(
		list.name,
		linkableOnce(list.entries),
	);
	await scheduleCollectionReconcile();
	const missing = (await queries.getCollectionEntries(collection.id)).length;
	return {
		collectionId: collection.id,
		name: collection.name,
		total: list.entries.filter(isIssueEntry).length,
		inLibrary: list.entries.length - missing,
	};
}

/** Events ("Infinity (Event)", a .cbl book with no number) are the only entries without "#". */
const isIssueEntry = (entry: ReadingListEntry) =>
	entry.number !== null || entry.title.includes("#");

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
