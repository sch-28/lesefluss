import { formatBytes } from "../../../utils/format-bytes";
import { formatCount } from "../../../utils/format-number";
export const DICTIONARY_LIMITS = Object.freeze({
	ifoBytes: 64 * 1024,
	words: 2_000_000,
	synonyms: 4_000_000,
	idxBytes: 128 * 1024 * 1024,
	synBytes: 128 * 1024 * 1024,
	dictBytes: 512 * 1024 * 1024,
	/** What a compressed `.dict.dz` may describe; its chunks inflate one at a time. */
	dictzipInflatedBytes: 1024 * 1024 * 1024,
	wordBytes: 256,
	entryBytes: 1024 * 1024,
	/** Everything an archive may inflate to while it is read. */
	archiveInflatedBytes: 1024 * 1024 * 1024,
	archiveEntries: 10_000,
});

export type DictionaryErrorCode =
	| "MISSING_FILES"
	| "MORE_THAN_ONE"
	| "NOT_STARDICT"
	| "UNPACK_FIRST"
	| "ARCHIVE_ENCRYPTED"
	| "ARCHIVE_DAMAGED"
	| "DESCRIPTION_DAMAGED"
	| "WORDLIST_MISMATCH"
	| "WORDLIST_DAMAGED"
	| "WORD_UNREADABLE"
	| "OUTSIDE_DEFINITIONS"
	| "DEFINITIONS_DAMAGED"
	| "TOO_LARGE"
	| "TOO_MANY_WORDS"
	| "ENTRY_TOO_LARGE"
	| "ALREADY_ADDED"
	| "TIMEOUT"
	| "NOT_ENOUGH_SPACE"
	| "STORAGE_FULL"
	| "UNSUPPORTED"
	| "READ_FAILED"
	| "CANCELLED";

export const DICTIONARY_MESSAGES: Record<Exclude<DictionaryErrorCode, "CANCELLED">, string> = {
	MISSING_FILES:
		"A dictionary needs its .ifo, .idx and .dict files. Pick all of them together, or one archive that holds them.",
	MORE_THAN_ONE: "Pick one dictionary at a time.",
	NOT_STARDICT: "This is not a StarDict dictionary.",
	UNPACK_FIRST: "Unpack the archive first and pick the files inside.",
	ARCHIVE_ENCRYPTED: "This archive is password-protected.",
	ARCHIVE_DAMAGED: "This archive is damaged.",
	DESCRIPTION_DAMAGED: "This dictionary is damaged: its .ifo description cannot be read.",
	WORDLIST_MISMATCH: "This dictionary is damaged: its word list does not match its description.",
	WORDLIST_DAMAGED: "This dictionary is damaged: its word list cannot be read.",
	WORD_UNREADABLE: "This dictionary is damaged: its word list holds a word that cannot be read.",
	OUTSIDE_DEFINITIONS:
		"This dictionary is damaged: its word list points past the end of its definitions.",
	DEFINITIONS_DAMAGED: "This dictionary is damaged: its definitions cannot be read.",
	TOO_LARGE: `Too large: dictionaries up to ${formatBytes(DICTIONARY_LIMITS.dictBytes)}.`,
	TOO_MANY_WORDS: `Too large: dictionaries up to ${formatCount(DICTIONARY_LIMITS.words)} words.`,
	ENTRY_TOO_LARGE: `Too large: a definition in this dictionary is over ${formatBytes(DICTIONARY_LIMITS.entryBytes)}.`,
	ALREADY_ADDED: "This dictionary is already added.",
	TIMEOUT: "Adding this dictionary took too long and was stopped.",
	NOT_ENOUGH_SPACE: "Not enough free space for this dictionary.",
	STORAGE_FULL: "The device ran out of space while adding this dictionary.",
	UNSUPPORTED: "This browser cannot store dictionaries.",
	READ_FAILED: "The file could not be read.",
};

export class DictionaryError extends Error {
	constructor(
		readonly code: DictionaryErrorCode,
		message: string = code === "CANCELLED" ? "Cancelled" : DICTIONARY_MESSAGES[code],
	) {
		super(message);
		this.name = "DictionaryError";
	}
}

export function refuse(code: DictionaryErrorCode): never {
	throw new DictionaryError(code);
}
