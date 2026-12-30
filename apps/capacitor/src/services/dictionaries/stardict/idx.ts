import { DICTIONARY_LIMITS, refuse } from "./errors";

export type IdxEntry = { word: string; offset: number; size: number };
export type SynEntry = { word: string; index: number };

const decoder = new TextDecoder("utf-8", { fatal: true });

/** The NUL-terminated word at `pos` and where its fields start. */
function wordAt(bytes: Uint8Array, pos: number): { word: string; next: number } {
	const window = bytes.subarray(pos, pos + DICTIONARY_LIMITS.wordBytes + 1);
	const end = window.indexOf(0);
	if (end < 0) {
		if (window.byteLength > DICTIONARY_LIMITS.wordBytes) refuse("WORD_UNREADABLE");
		refuse("WORDLIST_DAMAGED");
	}
	if (end === 0) refuse("WORD_UNREADABLE");
	try {
		return { word: decoder.decode(window.subarray(0, end)), next: pos + end + 1 };
	} catch {
		return refuse("WORD_UNREADABLE");
	}
}

export type IdxShape = { offsetBits: 32 | 64; wordCount: number; dictSize: number };

/**
 * The `.idx` word list in batches, every entry checked against the definitions
 * it points into. The count has to match the `.ifo` exactly, and the list has to
 * end where the file ends.
 */
export function* readIdx(
	bytes: Uint8Array,
	{ offsetBits, wordCount, dictSize }: IdxShape,
	batchSize = 5000,
): Generator<IdxEntry[]> {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const fieldBytes = offsetBits === 64 ? 12 : 8;
	let pos = 0;
	let seen = 0;
	let batch: IdxEntry[] = [];
	while (pos < bytes.byteLength) {
		if (seen >= wordCount) refuse("WORDLIST_MISMATCH");
		const { word, next } = wordAt(bytes, pos);
		if (next + fieldBytes > bytes.byteLength) refuse("WORDLIST_DAMAGED");
		let offset: number;
		if (offsetBits === 64) {
			const high = view.getUint32(next);
			// Past 2^53 a number loses bytes; no allowed dictionary is anywhere near.
			if (high >= 0x200000) refuse("OUTSIDE_DEFINITIONS");
			offset = high * 2 ** 32 + view.getUint32(next + 4);
		} else {
			offset = view.getUint32(next);
		}
		const size = view.getUint32(next + fieldBytes - 4);
		if (size > DICTIONARY_LIMITS.entryBytes) refuse("ENTRY_TOO_LARGE");
		if (offset + size > dictSize) refuse("OUTSIDE_DEFINITIONS");
		batch.push({ word, offset, size });
		seen++;
		pos = next + fieldBytes;
		if (batch.length >= batchSize) {
			yield batch;
			batch = [];
		}
	}
	if (seen !== wordCount) refuse("WORDLIST_MISMATCH");
	if (batch.length > 0) yield batch;
}

/** The `.syn` synonyms in batches; each names the index of its headword in the `.idx`. */
export function* readSyn(
	bytes: Uint8Array,
	{ synWordCount, wordCount }: { synWordCount: number; wordCount: number },
	batchSize = 5000,
): Generator<SynEntry[]> {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	let pos = 0;
	let seen = 0;
	let batch: SynEntry[] = [];
	while (pos < bytes.byteLength) {
		if (seen >= synWordCount) refuse("WORDLIST_MISMATCH");
		const { word, next } = wordAt(bytes, pos);
		if (next + 4 > bytes.byteLength) refuse("WORDLIST_DAMAGED");
		const index = view.getUint32(next);
		if (index >= wordCount) refuse("WORDLIST_DAMAGED");
		batch.push({ word, index });
		seen++;
		pos = next + 4;
		if (batch.length >= batchSize) {
			yield batch;
			batch = [];
		}
	}
	if (seen !== synWordCount) refuse("WORDLIST_MISMATCH");
	if (batch.length > 0) yield batch;
}
