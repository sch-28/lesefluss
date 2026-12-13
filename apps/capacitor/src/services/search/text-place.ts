import type { WordIndex } from "@lesefluss/core";
import { eq } from "drizzle-orm";
import { currentChapterIndex, hasWordAlignedChapters } from "../../utils/chapters";
import { db } from "../db";
import { bookKeys } from "../db/hooks/query-keys";
import { queries } from "../db/queries";
import { books } from "../db/schema";
import { queryClient } from "../query-client";

export type TextPlace = { word: number; chapter: string | null; percent: number };

/**
 * The word holding UTF-16 offset `char`, by the word index's own UTF-16 word
 * starts (`charOf`), never `wordOf`, which takes UTF-8 byte offsets. The reader's
 * `wordAtOrAfterChar` is out of reach here (module boundary) and returns the next
 * word for an offset inside a word, not this one.
 */
export function wordAtChar(
	wordIndex: Pick<WordIndex, "wordCount" | "charOf">,
	char: number,
): number {
	let lo = 0;
	let hi = wordIndex.wordCount;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		if (wordIndex.charOf(mid) <= char) lo = mid + 1;
		else hi = mid;
	}
	return Math.max(0, lo - 1);
}

const RECENT_BOOKS = 4;
const recent = new Map<string, Promise<WordIndex | null>>();
let loads: Promise<unknown> = Promise.resolve();

async function contentRev(bookId: string): Promise<number | null> {
	const [row] = await db
		.select({ rev: books.contentRev })
		.from(books)
		.where(eq(books.id, bookId))
		.limit(1);
	return row?.rev ?? null;
}

/**
 * A book's word index, kept for the last few books by content revision, so a revised
 * book never maps new offsets through its old words. Not the reader's cached index:
 * a revision does not invalidate it. Loads run one at a time, as a screen of hits
 * from many books would otherwise read all their texts at once.
 */
async function wordIndexOf(bookId: string): Promise<WordIndex | null> {
	const key = `${bookId}:${await contentRev(bookId)}`;
	let loading = recent.get(key);
	if (loading) recent.delete(key);
	else {
		loading = loads.then(() => queries.loadBookWordIndex(bookId));
		loads = loading.catch(() => {});
	}
	recent.set(key, loading);
	for (const old of recent.keys()) {
		if (recent.size <= RECENT_BOOKS) break;
		recent.delete(old);
	}
	loading.catch(() => recent.delete(key));
	return loading;
}

/** Where a text hit sits in its book: the word to open, its chapter and how far in; null without the book's text. */
export async function textPlace(bookId: string, char: number): Promise<TextPlace | null> {
	const wordIndex = await wordIndexOf(bookId);
	if (!wordIndex || wordIndex.wordCount === 0) return null;
	const word = wordAtChar(wordIndex, char);
	const chapters = await queryClient.fetchQuery({
		queryKey: bookKeys.chapters(bookId),
		queryFn: () => queries.getBookChapters(bookId),
	});
	const chapter = hasWordAlignedChapters(chapters, wordIndex.wordCount)
		? (chapters[currentChapterIndex(chapters, word)]?.title ?? null)
		: null;
	return { word, chapter, percent: Math.floor((word / wordIndex.wordCount) * 100) };
}

export const textPlaceKey = (bookId: string, char: number) =>
	[...bookKeys.wordIndex(bookId), "place", char] as const;
