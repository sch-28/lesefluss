import { minutesLeft } from "@/pages/reader/time-left";
import { bookWordTotal } from "@/pages/reader/use-heal-word-count";
import { chapterIndexAt } from "@/pages/reader/use-scrub-progress";
import type { Book, Chapter } from "@/services/db/schema";
import { formatReadingTime } from "@/utils/reading-time";

/** The classic reader's time left: after the percent for the book, on a line below for the chapter. */
export function timeLeftLabel(
	book: Book,
	chapters: readonly Chapter[],
	word: number,
	totalWords: number,
	wpm: number | null,
) {
	if (wpm === null) return { book: null, chapter: null };
	const index = chapterIndexAt(chapters, word);
	const left = minutesLeft(word, bookWordTotal(book.wordCount, totalWords), chapters, index, wpm);
	return {
		book: left.book > 0 && <> · {formatReadingTime(left.book)} left</>,
		chapter: left.chapter !== null && (
			<span className="reader-progress-chapter-time" data-testid="reader-chapter-time">
				{chapters[index].title} · {formatReadingTime(left.chapter)} left
			</span>
		),
	};
}
