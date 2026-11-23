import {
	DEFAULT_SETTINGS,
	type MeasuredReadingMode,
	type SpeedModel,
	timeLeftWpm,
} from "@lesefluss/core";
import type { Settings } from "../../services/db/schema";

/** The pace the time left is estimated at; null while the reader shows no time left. */
export function readingTimeWpm(
	settings: Settings | undefined,
	model: SpeedModel | undefined,
	bookId: string,
	mode: MeasuredReadingMode,
): number | null {
	if (!(settings?.showReadingTime ?? DEFAULT_SETTINGS.SHOW_READING_TIME)) return null;
	return timeLeftWpm(model, bookId, mode, settings?.wpm ?? DEFAULT_SETTINGS.WPM);
}

/** Minutes left in the book and, inside a chapter, in that chapter, at `wpm`. Both readers show these. */
export function minutesLeft(
	word: number,
	totalWords: number,
	chapters: readonly { startWord: number }[],
	chapterIndex: number,
	wpm: number,
): { book: number; chapter: number | null } {
	const pct = totalWords > 0 ? Math.min(100, (word / totalWords) * 100) : 0;
	const book = totalWords > 0 ? (totalWords * (1 - pct / 100)) / wpm : 0;
	const chapter = chapters[chapterIndex];
	if (!chapter) return { book, chapter: null };
	const end = chapters[chapterIndex + 1]?.startWord ?? totalWords;
	const progress =
		end > chapter.startWord
			? Math.max(0, (word - chapter.startWord) / (end - chapter.startWord))
			: 0;
	return { book, chapter: (Math.max(0, end - chapter.startWord) * (1 - progress)) / wpm };
}
