import { log } from "../../utils/log";
import { findDictionaryWords } from "../db/queries/dictionaries";
import type { DictionaryRow } from "../db/schema";
import type { OriginalsBackend } from "../originals/paths";
import {
	DICTZIP_HEAD_BYTES,
	dictzipReader,
	parseDictzip,
	type RangeSource,
} from "./stardict/dictzip";
import { type EntryPart, parseEntry } from "./stardict/entry";
import { DICTIONARY_LIMITS } from "./stardict/errors";
import { lookupKey } from "./stardict/key";

export type OfflineEntry = {
	/** The headword as the dictionary writes it, or the synonym that led to it. */
	headword: string;
	/** True when only the word without its English ending was found. */
	stemmed: boolean;
	parts: EntryPart[];
};

export type OfflineLookup = { dictionaryId: string; entries: OfflineEntry[]; failed: boolean };

const ENTRIES_PER_DICTIONARY = 5;
const ROW_LIMIT = 200;
// "s" before "es": "rates" must find rate, not rat; "boxes" still finds box since "boxe" misses.
const ENGLISH_ENDINGS = ["'s", "’s", "ing", "ed", "s", "es"];

const primaryLang = (lang: string | null | undefined) =>
	lang?.trim().toLowerCase().split(/[-_ ]/)[0] || null;

/** The folded word first, then for an English book the word without a plain ending. */
export function lookupKeys(word: string, bookLang: string | null | undefined): string[] {
	const key = lookupKey(word);
	const keys = [key];
	if (primaryLang(bookLang) !== "en") return keys;
	for (const ending of ENGLISH_ENDINGS) {
		if (!key.endsWith(ending)) continue;
		const stem = lookupKey(key.slice(0, -ending.length));
		if (stem.length >= 2 && !keys.includes(stem)) keys.push(stem);
	}
	return keys;
}

/**
 * Enabled dictionaries in the order the drawer shows them: those in the book's
 * language or without one first, each group in the user's order.
 */
export function dictionariesForBook(
	dictionaries: readonly DictionaryRow[],
	bookLang: string | null | undefined,
): DictionaryRow[] {
	const lang = primaryLang(bookLang);
	const enabled = dictionaries.filter((d) => d.enabled && d.status === "ready");
	const matches = (d: DictionaryRow) => !lang || !d.sourceLang || d.sourceLang === lang;
	return [...enabled.filter(matches), ...enabled.filter((d) => !matches(d))];
}

const readers = new Map<string, Promise<RangeSource>>();

function openDefinitions(store: OriginalsBackend, dictionary: DictionaryRow): Promise<RangeSource> {
	const cached = readers.get(dictionary.id);
	if (cached) return cached;
	const { dict, dictzip, dictBytes } = dictionary.files;
	const opened = (async (): Promise<RangeSource> => {
		if (!dictzip)
			return { size: dictBytes, read: (offset, length) => store.readRange(dict, offset, length) };
		const source = await store.open(dict);
		const head = await source.read(0, Math.min(DICTZIP_HEAD_BYTES, source.size));
		const dz = parseDictzip(head, source.size, await source.read(source.size - 8, 8));
		if (!dz) throw new Error("dictzip without its chunk table");
		return dictzipReader(source, dz);
	})();
	readers.set(dictionary.id, opened);
	opened.catch(() => readers.delete(dictionary.id));
	return opened;
}

/**
 * Looks a word up in the imported dictionaries, with no network. Per dictionary
 * the first key that has entries wins, so an exact headword hides the stem's.
 * A dictionary whose file cannot be read comes back `failed`, never hiding the others.
 */
export async function lookupOffline(
	word: string,
	dictionaries: readonly DictionaryRow[],
	store: OriginalsBackend,
	bookLang: string | null | undefined,
): Promise<OfflineLookup[]> {
	if (dictionaries.length === 0) return [];
	const keys = lookupKeys(word, bookLang);
	const hits = await findDictionaryWords(keys, ROW_LIMIT);

	return Promise.all(
		dictionaries.map(async (dictionary): Promise<OfflineLookup> => {
			const own = hits.filter((h) => h.dictionaryId === dictionary.id);
			const key = keys.find((k) => own.some((h) => h.key === k));
			const seen = new Set<string>();
			const rows = own.filter((h) => {
				const at = `${h.offset}:${h.size}`;
				if (h.key !== key || seen.has(at)) return false;
				seen.add(at);
				return true;
			});
			try {
				const reader = rows.length > 0 ? await openDefinitions(store, dictionary) : null;
				const entries: OfflineEntry[] = [];
				for (const row of rows.slice(0, ENTRIES_PER_DICTIONARY)) {
					if (!reader) break;
					if (row.size > DICTIONARY_LIMITS.entryBytes || row.offset + row.size > reader.size)
						continue;
					const bytes = await reader.read(row.offset, row.size);
					const parts = parseEntry(bytes, dictionary.ifoMeta.sameTypeSequence);
					if (parts.length === 0) continue;
					entries.push({ headword: row.word ?? row.key, stemmed: key !== keys[0], parts });
				}
				return { dictionaryId: dictionary.id, entries, failed: false };
			} catch (err) {
				log.warn("dictionaries", "reading a definition failed:", err);
				return { dictionaryId: dictionary.id, entries: [], failed: true };
			}
		}),
	);
}
