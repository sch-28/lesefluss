import { useCallback, useEffect, useState } from "react";
import { useChapterAutoAdvance } from "@/pages/reader/chapter-auto-advance";
import { ChapterButtons } from "@/pages/reader/chapter-buttons";
import { NextChapterFooter } from "@/pages/reader/next-chapter-footer";
import { queryHooks } from "@/services/db/hooks";
import type { Book } from "@/services/db/schema";
import { useBookFinish } from "./book-finish";
import { useTextEnd } from "./collection-next";
import { useFinishOnReadEnd } from "./finish-on-end";
import type { ReaderSession } from "./reader-session";
import type { LayoutView } from "./use-layout-view";

/** A freshly fetched chapter is empty for a moment; it must not advance on mount. */
const MIN_CHAPTER_WORDS = 32;

/**
 * A web serial's chapters, as on the classic reader: each is its own book with
 * its own position, and the reader moves on by opening the next one. Settling
 * on the last word or RSVP running out moves on by itself; at the end of the
 * chapter the reading bar offers previous and next, and the header always does.
 * Any other book's end offers Mark as finished and the next one in its ordered collection.
 */
export function useChapterNav(
	book: Book,
	view: LayoutView | null,
	session: ReaderSession | null,
	isTextShown: boolean,
) {
	const controller = session?.controller;
	const wordCount = session?.renderer.model.wordChars.length ?? 0;
	const { tryAdvance, tryRetreat } = useChapterAutoAdvance(book);
	const { data: counts } = queryHooks.useSeriesChapterCounts();
	const total = book.seriesId != null ? counts?.get(book.seriesId) : undefined;
	const hasPrev = book.chapterIndex != null && book.chapterIndex > 0;
	const hasNext = book.chapterIndex != null && total != null && book.chapterIndex < total - 1;
	const [isAtEnd, setAtEnd] = useState(false);
	const isSerial = book.seriesId != null;
	const finish = useBookFinish(book.id, book.finishedAt);
	useFinishOnReadEnd(finish, controller, view, wordCount);
	const endOffer = useTextEnd(book, view, isTextShown, finish);

	useEffect(() => {
		if (!isSerial || !view || !controller) return;
		const check = () => setAtEnd((view.api.visibleWords()?.last ?? -1) >= wordCount - 1);
		check();
		const stopMoves = view.onMoved(check);
		const stopSaves = controller.subscribe((word, source) => {
			check();
			// As on the classic reader: reading on settles there; a tap on the last word does not leave.
			if (source !== "settle" || controller.browseAnchor() !== null) return;
			if (wordCount > MIN_CHAPTER_WORDS && word >= wordCount - 1) void tryAdvance();
		});
		return () => {
			stopMoves();
			stopSaves();
		};
	}, [isSerial, view, controller, wordCount, tryAdvance]);

	// Moving on to the next chapter means the browsed spot was read.
	const next = () => {
		if (controller?.browseAnchor()) controller.readFromHere();
		void tryAdvance();
	};
	// The row is held for the whole chapter: showing it only at the end would shrink the text and move the page.
	const footer = isSerial ? (
		<div
			className={isAtEnd ? undefined : "invisible"}
			inert={!isAtEnd}
			data-testid="chapter-nav-row"
		>
			<NextChapterFooter
				hasPrev={hasPrev}
				hasNext={hasNext}
				onNext={next}
				onPrev={() => void tryRetreat()}
			/>
		</div>
	) : (
		endOffer
	);
	const headerNav = isSerial ? (
		<ChapterButtons
			hasPrev={hasPrev}
			hasNext={hasNext}
			onPrev={() => void tryRetreat()}
			onNext={next}
		/>
	) : null;
	const onRsvpFinished = useCallback(() => {
		finish.byReading();
		return tryAdvance();
	}, [finish.byReading, tryAdvance]);
	return { footer, headerNav, onRsvpFinished };
}
