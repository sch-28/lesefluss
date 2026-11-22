import { IMPORTER_VERSION } from "@lesefluss/book-import";
import {
	type EqualRun,
	fitsItsText,
	MAX_EQUAL_RUNS,
	revisionContentHash,
	tokenizerVersionOf,
	translateWordPosition,
	utf8ByteLength,
	WordIndex,
} from "@lesefluss/core";
import { chaptersOnShownWords, hasWordAlignedChapters } from "../../utils/chapters";
import { queries } from "../db/queries";
import type { Book, Chapter, LinkRange } from "../db/schema";
import { errorMessage, reportEvent } from "../telemetry";
import { retokenizeOffThread } from "./retokenize-off-thread";
import { type ReviseResult, reviseBook } from "./revise";

export type RetokenizeStage = "counting" | "saving";

export type RetokenizeRefusal =
	| Exclude<ReviseResult, { ok: true }>["reason"]
	| "not-eligible"
	| "too-many-changes";

export type RetokenizeResult =
	| { ok: true; missingBefore: number }
	| { ok: false; reason: RetokenizeRefusal };

type RetokenizableBook = Pick<Book, "isCopy" | "deleted" | "tokenizerVersion" | "seriesId">;

/**
 * The owner's own version 1 book: serial chapters stay version 1 for good
 * (ADR-0007), since every device counts a fetched chapter itself.
 */
export function canRetokenize(book: RetokenizableBook): boolean {
	return (
		!book.isCopy &&
		!book.deleted &&
		!book.seriesId &&
		tokenizerVersionOf(book.tokenizerVersion) === 1
	);
}

const MISSING_KEY_PREFIX = "lesefluss:missing-words:";

type MissingWordsBook = Pick<Book, "id" | "contentRev" | "wordCount" | "size">;

// A signed-out revision keeps the revision number, so the count and size name the text too.
const textKeyOf = (book: MissingWordsBook) => `${book.contentRev}:${book.wordCount}:${book.size}`;

/** The count this device remembers for the book's current text, if any. */
export function cachedMissingWordsOf(book: MissingWordsBook): number | null {
	try {
		const raw = localStorage.getItem(MISSING_KEY_PREFIX + book.id);
		if (!raw) return null;
		const cached = JSON.parse(raw) as { text?: unknown; missing?: unknown };
		return cached.text === textKeyOf(book) && typeof cached.missing === "number"
			? cached.missing
			: null;
	} catch {
		return null;
	}
}

function writeCachedMissing(book: MissingWordsBook, missing: number): void {
	try {
		localStorage.setItem(
			MISSING_KEY_PREFIX + book.id,
			JSON.stringify({ text: textKeyOf(book), missing }),
		);
	} catch {
		// best-effort: without storage the next visit counts again
	}
}

/**
 * How many words version 2 counts in the stored text that version 1 dropped:
 * symbols, and words in scripts outside Latin. Counted once per text, off the
 * main thread, and remembered on this device.
 */
export async function missingWordsOf(book: MissingWordsBook, content: string): Promise<number> {
	const cached = cachedMissingWordsOf(book);
	if (cached !== null) return cached;
	const { missing } = await retokenizeOffThread(content);
	writeCachedMissing(book, missing);
	return missing;
}

/**
 * Counts the stored text again with tokenizer version 2, as the book's next
 * revision: the same text, so every old word is the new word holding its first
 * character, and every anchor moves through that exact map. Never automatic;
 * only the owner's tap starts it.
 */
export async function retokenizeBook(
	bookId: string,
	options: { onStage?: (stage: RetokenizeStage) => void } = {},
): Promise<RetokenizeResult> {
	const book = await queries.getBook(bookId);
	if (!book || book.deleted) return { ok: false, reason: "unknown" };
	if (book.isCopy) return { ok: false, reason: "not-owner" };
	if (!canRetokenize(book)) return { ok: false, reason: "not-eligible" };
	const stored = await queries.getBookContent(bookId);
	if (!stored) return { ok: false, reason: "unknown" };

	options.onStage?.("counting");
	let map: Awaited<ReturnType<typeof retokenizeOffThread>>;
	try {
		map = await retokenizeOffThread(stored.content);
	} catch (err) {
		reportEvent("book_retokenize_error", { message: errorMessage(err) });
		return { ok: false, reason: "unknown" };
	}
	if (map.missing === 0 || map.runs.length === 0) return { ok: false, reason: "not-eligible" };
	if (map.runs.length > MAX_EQUAL_RUNS || !fitsItsText(map.runs, stored.content))
		return { ok: false, reason: "too-many-changes" };

	options.onStage?.("saving");
	const result = await reviseBook({
		bookId,
		fromRev: book.contentRev,
		content: stored.content,
		markup: stored.markup,
		chapters: shiftedChapters(stored.chapters, stored.content, book.wordCount, map.runs),
		linkRanges: shiftedLinkRanges(stored.linkRanges, map.runs),
		tokenizerVersion: 2,
		wordCount: map.wordsAfter,
		size: utf8ByteLength(stored.content),
		contentHash: revisionContentHash(stored.content, 2),
		runs: map.runs,
		keepsText: false,
		importerVersion: book.importerVersion ?? IMPORTER_VERSION,
	});
	reportEvent("book_retokenize", {
		extra: { outcome: result.ok ? "revised" : result.reason, missing: map.missing },
	});
	return result.ok ? { ok: true, missingBefore: map.missing } : result;
}

function parsedArray<T>(json: string | null): T[] | null {
	if (!json) return null;
	try {
		const parsed: unknown = JSON.parse(json);
		return Array.isArray(parsed) ? (parsed as T[]) : null;
	} catch {
		return null;
	}
}

/**
 * Chapters move from the starts the reader shows: version 2 counts a heading's
 * `#` as a word, so a start floored onto the word before it would no longer be
 * lifted. Byte-offset chapters of old imports are not word starts and stay.
 */
function shiftedChapters(
	json: string | null,
	content: string,
	wordCount: number,
	runs: readonly EqualRun[],
): string | null {
	const chapters = parsedArray<Chapter>(json);
	if (!chapters || !hasWordAlignedChapters(chapters, wordCount)) return json;
	const shown = chaptersOnShownWords(chapters, WordIndex.build(content, 1), content);
	return JSON.stringify(
		shown.map(({ storedStartWord: _, ...c }) => ({
			...c,
			startWord: translateWordPosition(runs, c.startWord, "forward").position,
		})),
	);
}

function shiftedLinkRanges(json: string | null, runs: readonly EqualRun[]): string | null {
	const links = parsedArray<LinkRange>(json);
	if (!links) return json;
	return JSON.stringify(
		links.map((l) => ({
			...l,
			startWord: translateWordPosition(runs, l.startWord, "forward").position,
			endWord: translateWordPosition(runs, l.endWord, "backward").position,
		})),
	);
}
