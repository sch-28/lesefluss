import type { BookmarkRow } from "@/pages/reader/bookmark-list";
import { lastAtOrBefore } from "@/pages/reader/use-reader-bookmarks";
import type { Bookmark, Chapter } from "@/services/db/schema";
import { type BookModel, wordAtOrAfterChar } from "../model/book-model";

const BOOKMARK_LINE_WORDS = 12;

/** The table of contents, each chapter at the word its text starts with. */
export function chaptersOf({ markup, wordChars }: BookModel): Chapter[] {
	return markup.chapters.map((c) => ({
		title: c.title,
		startWord: wordAtOrAfterChar(wordChars, c.start),
		...(c.level !== undefined && { level: c.level }),
	}));
}

/** The first word of every block, in reading order, for a scrub to land on a clean edge. */
export function blockStartWords({ markup, wordChars }: BookModel): number[] {
	const words = new Set(markup.blocks.map((b) => wordAtOrAfterChar(wordChars, b.start)));
	return [...words].filter((w) => w < wordChars.length).sort((a, b) => a - b);
}

/** The index of the last of the sorted `words` at or before `word`, else 0. */
export function lastIndexAtOrBefore(words: readonly number[], word: number): number {
	let lo = 0;
	let hi = words.length;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		if (words[mid] <= word) lo = mid + 1;
		else hi = mid;
	}
	return Math.max(0, lo - 1);
}

/** The bookmark list's rows, as the classic reader shows them. */
export function bookmarkRows(
	bookmarks: readonly Bookmark[],
	chapters: readonly Chapter[],
	{ text, wordChars }: BookModel,
): BookmarkRow[] {
	const total = wordChars.length;
	return bookmarks.map((b) => ({
		id: b.id,
		word: b.word,
		label: b.label,
		createdAt: b.createdAt,
		chapterTitle: lastAtOrBefore(chapters, b.word, (ch) => ch.startWord)?.title ?? null,
		percent: total > 0 ? Math.min(100, Math.round((b.word / total) * 100)) : 0,
		firstLine: text
			.slice(
				wordChars[b.word] ?? text.length,
				wordChars[b.word + BOOKMARK_LINE_WORDS] ?? text.length,
			)
			.replace(/\s+/g, " ")
			.trim(),
	}));
}
