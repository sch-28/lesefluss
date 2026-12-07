import { type ReactNode, useMemo, useRef } from "react";
import type { ReaderApi } from "@/pages/reader/reader-api/types";
import { chapterIndexAt, useScrubProgress } from "@/pages/reader/use-scrub-progress";
import type { Book } from "@/services/db/schema";
import { formatPercent } from "@/utils/format-percent";
import { lastIndexAtOrBefore } from "./book-outline";
import { wordPercent } from "./browse-strip";
import type { BookOutline } from "./outline";
import type { ProgressExtras } from "./progress-label";
import { ScrubFrame, ScrubTrack } from "./scrub-track";
import { timeLeftLabel } from "./time-left-label";
import type { RsvpSlot } from "./use-rsvp";

type Props = {
	book: Book;
	outline: BookOutline;
	/** Where the view is; the bar follows it. */
	viewWord: number | null;
	browseAnchor: number | null;
	bookmarks: readonly { id: string; word: number }[];
	api: ReaderApi | null;
	rsvp: RsvpSlot | null;
	extras: ProgressExtras;
	/** Collapsed to its line at rest; a tap or drag on it still works. */
	isResting: boolean;
	/** A window of `WIDE_MIN_PX` or more: the bar spans it as a `BottomBand`. */
	isWide?: boolean;
	onShow: () => void;
	overlay?: ReactNode;
};

const noop = () => {};

/**
 * The reader's progress bar. A drag shows its target and, on release,
 * jumps there as a preview; in RSVP the word is RSVP's at once, as RSVP's own
 * steps are.
 */
export function ScrubBar({
	book,
	outline,
	viewWord,
	browseAnchor,
	bookmarks,
	api,
	rsvp,
	extras,
	isResting,
	isWide = false,
	onShow,
	overlay,
}: Props) {
	const { wordCount: total, blockStarts: starts, chapters } = outline;
	const lastWordRef = useRef<number | null>(null);
	const showInRsvp = (word: number) => {
		rsvp?.handle.current?.pause();
		rsvp?.handle.current?.showWord(word);
		rsvp?.bridge.report(word, false);
	};
	const jump = (word: number) => (rsvp ? showInRsvp(word) : api?.goToWord(word));
	const scrub = useScrubProgress({
		book,
		readerMode: rsvp ? "rsvp" : "standard",
		totalWords: total,
		paragraphStartWords: starts,
		findParagraphIndexForWord: (word) => lastIndexAtOrBefore(starts, word),
		jumpToWord: (word) => api?.goToWord(word),
		savePosition: showInRsvp,
		lastWordRef,
		setProgressWord: noop,
		setRsvpInitWord: noop,
		setProgressBarVisible: onShow,
		isReadingAloud: () => false,
	});
	const pctOf = (word: number) => wordPercent(word, total);
	const pct = pctOf(viewWord ?? 0);
	const bubbleWord = scrub.previewWord ?? viewWord ?? 0;
	const chapterAt = (word: number) => chapters[chapterIndexAt(chapters, word)]?.title;
	const chapterTitle = chapterAt(viewWord ?? 0);
	const chapterStarts = useMemo(() => chapters.map((c) => c.startWord), [chapters]);
	const left = timeLeftLabel(book, chapters, viewWord ?? 0, total, extras.timeLeftWpm);
	const pointer = {
		ref: scrub.progressBarRef,
		onPointerDown: scrub.handleProgressPointerDown,
		onPointerMove: scrub.handleProgressPointerMove,
		onPointerUp: scrub.handleProgressPointerUp,
		onPointerCancel: scrub.handleProgressPointerCancel,
	};
	const isBubbleShown = scrub.isDragging || scrub.isShowingInfo;
	return (
		<ScrubFrame
			isWide={isWide}
			isResting={isResting}
			pointer={pointer}
			track={
				<ScrubTrack
					bubble={
						isBubbleShown ? { chapterTitle: chapterAt(bubbleWord), pct: pctOf(bubbleWord) } : null
					}
					extras={extras}
					isResting={isResting}
					browseAnchor={browseAnchor}
					bookmarks={bookmarks}
					pctOf={pctOf}
					slider={{ pct, chapterTitle, word: viewWord ?? 0, total }}
					chapterStarts={chapterStarts}
					onJump={jump}
				/>
			}
			label={
				<span>
					{formatPercent(pct)}
					{left.book}
					{extras.label}
				</span>
			}
			chapter={isWide ? left.chapter || chapterTitle : left.chapter}
			overlay={overlay}
		/>
	);
}
