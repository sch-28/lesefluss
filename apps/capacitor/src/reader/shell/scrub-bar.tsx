import { useMemo, useRef } from "react";
import type { ReaderApi } from "@/pages/reader/reader-api/types";
import { ScrubBubble } from "@/pages/reader/scrub-bubble";
import { chapterIndexAt, useScrubProgress } from "@/pages/reader/use-scrub-progress";
import type { Book, Chapter } from "@/services/db/schema";
import { formatPercent } from "@/utils/format-percent";
import type { BookModel } from "../model/book-model";
import { blockStartWords, lastIndexAtOrBefore } from "./book-outline";
import type { ProgressExtras } from "./progress-label";
import { ProgressSlider } from "./progress-slider";
import { timeLeftLabel } from "./time-left-label";
import type { RsvpSlot } from "./use-rsvp";

type Props = {
	book: Book;
	model: BookModel;
	chapters: readonly Chapter[];
	/** Where the view is; the bar follows it. */
	viewWord: number | null;
	browseAnchor: number | null;
	bookmarks: readonly { id: string; word: number }[];
	api: ReaderApi | null;
	rsvp: RsvpSlot | null;
	extras: ProgressExtras;
	/** Collapsed to its line, as the classic reader's at rest; a tap or drag on it still works. */
	isResting: boolean;
	onShow: () => void;
};

const noop = () => {};

/**
 * The classic reader's progress bar. A drag shows its target and, on release,
 * jumps there as a preview; in RSVP the word is RSVP's at once, as RSVP's own
 * steps are.
 */
export function ScrubBar({
	book,
	model,
	chapters,
	viewWord,
	browseAnchor,
	bookmarks,
	api,
	rsvp,
	extras,
	isResting,
	onShow,
}: Props) {
	const total = model.wordChars.length;
	const starts = useMemo(() => blockStartWords(model), [model]);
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
	const pctOf = (word: number) => (total > 0 ? Math.min(100, (word / total) * 100) : 0);
	const pct = pctOf(viewWord ?? 0);
	const bubbleWord = scrub.previewWord ?? viewWord ?? 0;
	const chapterTitle = chapters[chapterIndexAt(chapters, viewWord ?? 0)]?.title;
	const chapterStarts = useMemo(() => chapters.map((c) => c.startWord), [chapters]);
	const left = timeLeftLabel(book, chapters, viewWord ?? 0, total, extras.timeLeftWpm);
	return (
		<div
			ref={scrub.progressBarRef}
			className={
				isResting ? "reader-progress-bar reader-progress-bar--resting" : "reader-progress-bar"
			}
			style={{ position: "relative", width: "100%" }}
			data-testid="labs-scrub-bar"
			data-toast-clear={isResting ? undefined : ""}
			onPointerDown={scrub.handleProgressPointerDown}
			onPointerMove={scrub.handleProgressPointerMove}
			onPointerUp={scrub.handleProgressPointerUp}
			onPointerCancel={scrub.handleProgressPointerCancel}
		>
			{(scrub.isDragging || scrub.isShowingInfo) && (
				<ScrubBubble
					chapterTitle={chapters[chapterIndexAt(chapters, bubbleWord)]?.title}
					pct={pctOf(bubbleWord)}
				/>
			)}
			{extras.markers(isResting)}
			<div className="reader-browse-anchor-row reader-browse-anchor-row--flush" aria-hidden>
				{browseAnchor !== null && (
					<div className="reader-browse-anchor" style={{ left: `${pctOf(browseAnchor)}%` }} />
				)}
				{bookmarks.map(({ id, word }) => (
					<div key={id} className="reader-bookmark-tick" style={{ left: `${pctOf(word)}%` }} />
				))}
			</div>
			<ProgressSlider
				pct={pct}
				valueText={chapterTitle ? `${formatPercent(pct)}, ${chapterTitle}` : formatPercent(pct)}
				word={viewWord ?? 0}
				total={total}
				chapterStarts={chapterStarts}
				onJump={jump}
			/>
			{!isResting && extras.ticks}
			<div className="reader-progress-label reader-progress-label--two-lines">
				<span>
					{formatPercent(pct)}
					{left.book}
					{extras.label}
				</span>
				{left.chapter}
			</div>
		</div>
	);
}
