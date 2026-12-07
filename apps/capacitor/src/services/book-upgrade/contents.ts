import {
	BOOK_FORMAT_IMPORTER_VERSION,
	type BookPayload,
	IMPORTER_VERSION,
	utf8ByteLength,
} from "@lesefluss/book-import";
import {
	type BookMarkup,
	identityMap,
	parseBookMarkup,
	projectBookMarkup,
	revisionContentHash,
	serializeBookMarkup,
	tokenizerVersionOf,
	translateWordPosition,
	type WordIndex,
} from "@lesefluss/core";
import { log } from "../../utils/log";
import { queries } from "../db/queries";
import type { Book, Chapter } from "../db/schema";
import { errorMessage, reportEvent } from "../telemetry";
import { matchOriginal, type OriginalMatch } from "./match";
import { type ReviseResult, reviseBook } from "./revise";
import { idle, reparseOriginal } from "./triggers";

export type ContentsRefusal =
	| Exclude<ReviseResult, { ok: true }>["reason"]
	| "no-original"
	| "too-different"
	| "unreadable";

export type ContentsResult = { ok: true; added: number } | { ok: false; reason: ContentsRefusal };

type Rebuilt = {
	chapters: Chapter[];
	/** The stored markup with the original's chapters, or null for a book without markup. */
	markup: BookMarkup | null;
	/** Entries of the original's Contents the stored one lacks. */
	added: number;
};

type Stored = {
	content: string;
	markup: string | null;
	chapters: string | null;
	linkRanges: string | null;
};

/** The original's Contents entries on the stored words; an entry past the matched text is dropped. */
function projectChapters(
	payload: BookPayload,
	match: Extract<OriginalMatch, { ok: true }>,
): Chapter[] {
	const last = match.runs.at(-1);
	const matchedEnd = last ? last.from + last.length : 0;
	return (payload.chapters ?? []).flatMap((ch) => {
		const word = match.originalIndex.firstShownWord(ch.startByte);
		if (word >= matchedEnd) return [];
		const startWord = translateWordPosition(match.runs, word, "forward").position;
		return [{ title: ch.title, startWord, ...(ch.level && { level: ch.level }) }];
	});
}

function projectMarkupChapters(
	payload: BookPayload,
	stored: { content: string; index: WordIndex },
	match: Extract<OriginalMatch, { ok: true }>,
): BookMarkup["chapters"] | null {
	if (!payload.markup) return null;
	const chaptersOnly: BookMarkup = {
		...payload.markup,
		blocks: [],
		marks: [],
		headings: [],
		imageAnchors: [],
		pageBreaks: [],
	};
	return (
		projectBookMarkup(
			chaptersOnly,
			{ text: payload.content, index: match.originalIndex },
			{ text: stored.content, index: stored.index },
			match.runs,
		)?.chapters ?? null
	);
}

const key = (c: { title: string; startWord: number }) => `${c.startWord}\u0000${c.title}`;

function rebuild(
	payload: BookPayload,
	stored: Stored,
	index: WordIndex,
	match: Extract<OriginalMatch, { ok: true }>,
): Rebuilt | null {
	const chapters = projectChapters(payload, match);
	const had = new Set(queries.parseChapters(stored.chapters).map(key));
	const added = chapters.filter((c) => !had.has(key(c))).length;
	if (!stored.markup) return { chapters, markup: null, added };
	const markup = parseBookMarkup(stored.markup, stored.content);
	const markupChapters = projectMarkupChapters(payload, { content: stored.content, index }, match);
	if (!markup || !markupChapters) return null;
	return { chapters, markup: { ...markup, chapters: markupChapters }, added };
}

type Plan =
	| { ok: true; book: Book; stored: Stored; index: WordIndex; rebuilt: Rebuilt }
	| { ok: false; reason: ContentsRefusal };

async function plan(bookId: string): Promise<Plan> {
	const book = await queries.getBook(bookId);
	if (!book || book.deleted) return { ok: false, reason: "unknown" };
	if (book.isCopy) return { ok: false, reason: "not-owner" };
	if (!book.filePath) return { ok: false, reason: "no-original" };
	let payload: BookPayload;
	try {
		payload = await reparseOriginal(book.filePath, bookId);
	} catch (err) {
		log.warn("book-upgrade", `re-reading the original of ${bookId} failed:`, err);
		reportEvent("book_contents_error", { message: errorMessage(err) });
		return { ok: false, reason: "unreadable" };
	}
	const stored = await queries.getBookContent(bookId);
	const index = await queries.loadBookWordIndex(bookId);
	if (!stored || !index) return { ok: false, reason: "unknown" };
	const tokenizerVersion = tokenizerVersionOf(book.tokenizerVersion);
	const match = await matchOriginal(
		{ content: stored.content, tokenizerVersion, wordIndex: index },
		payload.content,
	);
	if (!match.ok) return { ok: false, reason: "too-different" };
	const rebuilt = rebuild(payload, stored, index, match);
	if (!rebuilt) return { ok: false, reason: "too-different" };
	return { ok: true, book, stored, index, rebuilt };
}

const MISSING_KEY_PREFIX = "lesefluss:missing-contents:";

/** The count depends on the stored revision and on the importer that reads the original. */
const countKeyOf = (book: Pick<Book, "contentRev">) =>
	`${book.contentRev}:${BOOK_FORMAT_IMPORTER_VERSION}`;

/** Refusals the same revision and importer would give again; a failed read may pass. */
const LASTING_REFUSALS: ReadonlySet<ContentsRefusal> = new Set([
	"no-original",
	"not-owner",
	"too-different",
]);

/** The count an earlier visit made of this revision, so the detail page re-reads no original. */
export function cachedMissingContentsOf(book: Pick<Book, "id" | "contentRev">): number | null {
	try {
		const raw = localStorage.getItem(MISSING_KEY_PREFIX + book.id);
		if (!raw) return null;
		const cached = JSON.parse(raw) as { text?: unknown; missing?: unknown };
		return cached.text === countKeyOf(book) && typeof cached.missing === "number"
			? cached.missing
			: null;
	} catch {
		return null;
	}
}

function writeCachedMissing(book: Book, missing: number): void {
	try {
		localStorage.setItem(
			MISSING_KEY_PREFIX + book.id,
			JSON.stringify({ text: countKeyOf(book), missing }),
		);
	} catch {
		// best-effort: without storage the next visit counts again
	}
}

/** How many Contents entries the kept original has that the book lacks; 0 when it cannot tell. */
export async function missingContentsOf(bookId: string): Promise<number> {
	await idle();
	const planned = await plan(bookId);
	if (planned.ok) {
		writeCachedMissing(planned.book, planned.rebuilt.added);
		return planned.rebuilt.added;
	}
	if (LASTING_REFUSALS.has(planned.reason)) {
		const book = await queries.getBook(bookId);
		if (book) writeCachedMissing(book, 0);
	}
	return 0;
}

/**
 * The book's Contents rebuilt from its kept original by the current importer,
 * as a revision that keeps the text: the words, their numbering and every
 * anchor on them (position, highlights, bookmarks) stay byte for byte.
 */
export async function rebuildContents(bookId: string): Promise<ContentsResult> {
	const planned = await plan(bookId);
	if (!planned.ok) return planned;
	const { book, stored, index, rebuilt } = planned;
	if (rebuilt.added === 0) {
		writeCachedMissing(book, 0);
		return { ok: true, added: 0 };
	}
	const tokenizerVersion = tokenizerVersionOf(book.tokenizerVersion);
	const result = await reviseBook({
		bookId,
		fromRev: book.contentRev,
		content: stored.content,
		markup: rebuilt.markup ? serializeBookMarkup(rebuilt.markup) : stored.markup,
		chapters: rebuilt.chapters.length ? JSON.stringify(rebuilt.chapters) : null,
		linkRanges: stored.linkRanges,
		tokenizerVersion,
		wordCount: index.wordCount,
		size: book.size || utf8ByteLength(stored.content),
		contentHash: book.contentHash ?? revisionContentHash(stored.content, tokenizerVersion),
		runs: identityMap(index.wordCount),
		keepsText: true,
		importerVersion: book.importerVersion ?? IMPORTER_VERSION,
	});
	reportEvent("book_contents", {
		extra: { outcome: result.ok ? "rebuilt" : result.reason, added: rebuilt.added },
	});
	if (!result.ok) return result;
	// Without sync the revision keeps its contentRev, so the old count would still match.
	const revised = await queries.getBook(bookId);
	if (revised) writeCachedMissing(revised, 0);
	return { ok: true, added: rebuilt.added };
}
