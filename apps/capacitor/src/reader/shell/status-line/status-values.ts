import type { ReaderStatusItem } from "@lesefluss/core";
import { minutesLeft } from "@/pages/reader/time-left";
import { chapterIndexAt } from "@/pages/reader/use-scrub-progress";
import { pageLabel } from "@/services/page-books";
import { formatPercent } from "@/utils/format-percent";
import { formatReadingTime } from "@/utils/reading-time";
import type { PageLayout } from "../../layouts/page-layout";
import { wordPercent } from "../browse-strip";
import { pagePercent } from "../page-slider";

/** The reading facts, each null where the book or view has none; the clock and battery are the device's. */
export type StatusValues = Record<Exclude<ReaderStatusItem, "clock" | "battery">, string | null>;

type Chapter = { title: string; startWord: number };

const pagesLeftLabel = (left: number) =>
	left <= 0 ? "Last page in chapter" : `${left} ${left === 1 ? "page" : "pages"} left in chapter`;

/**
 * A text book's facts at `word`. The page layout counts its screens in the
 * chapter (the book without chapters); scroll has no pages and times what is left.
 */
export function textStatus({
	word,
	wordCount,
	chapters,
	pagesIn,
	paceWpm,
}: {
	word: number;
	wordCount: number;
	chapters: readonly Chapter[];
	/** Null in scroll. */
	pagesIn: PageLayout["pagesIn"] | null;
	paceWpm: number;
}): StatusValues | null {
	const index = chapterIndexAt(chapters, word);
	const chapter = chapters[index];
	const span = chapter
		? { start: chapter.startWord, end: chapters[index + 1]?.startWord ?? wordCount }
		: { start: 0, end: wordCount };
	const pages = pagesIn?.(span) ?? null;
	// Right after a turn `word` can still be the last screen's: wait for it rather than show its chapter.
	if (pagesIn && !pages) return null;
	return {
		page: pages ? `${pages.page} of ${pages.pages}${chapter ? " in chapter" : ""}` : null,
		percent: formatPercent(wordPercent(word, wordCount)),
		chapterTitle: chapter?.title || null,
		chapterLeft: !chapter
			? null
			: pages
				? pagesLeftLabel(pages.pages - pages.page)
				: `${formatReadingTime(minutesLeft(word, wordCount, chapters, index, paceWpm).chapter ?? 0)} left in chapter`,
	};
}

/** A page view's facts on `page`: real pages, so what is left counts pages, never minutes. */
export function pageStatus({
	page,
	pageCount,
	position,
	wordCount,
	chapters,
	pageOf,
}: {
	page: number;
	pageCount: number;
	position: number;
	wordCount: number;
	chapters: readonly Chapter[];
	pageOf: (word: number) => number;
}): StatusValues {
	const index = chapterIndexAt(chapters, position);
	const chapter = chapters[index];
	const endPage = chapters[index + 1] ? pageOf(chapters[index + 1].startWord) : pageCount;
	// As the page bar fills: the last page reads 100%.
	const percent = pageCount > 0 ? pagePercent(page, pageCount) : wordPercent(position, wordCount);
	return {
		page: pageCount > 0 ? pageLabel(page, pageCount) : null,
		percent: formatPercent(percent),
		chapterTitle: chapter?.title || null,
		chapterLeft: chapter ? pagesLeftLabel(endPage - page - 1) : null,
	};
}
