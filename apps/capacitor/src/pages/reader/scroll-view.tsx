/**
 * ScrollView: virtualized scroll-mode reader. Owns VList, fine-scroll
 * machinery, skeleton overlay, scroll handlers, and the suppress-refs
 * that keep programmatic jumps from clobbering saved positions. Cross-mode
 * state (activeWord, progressWord, lastWordRef, savePosition) lives in
 * the parent and is plumbed in via callbacks. Word units throughout.
 */
import { isMotionReduced } from "@lesefluss/ui/use-prefers-reduced-motion";
import type React from "react";
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import type { VListHandle } from "virtua";
import { VList } from "virtua";
import {
	effectiveTextAlign,
	readerFontFace,
	readerFontStack,
	type TextAlign,
	type TextSpacing,
	textAlignVars,
	textSpacingKey,
	textSpacingVars,
} from "../../hooks/use-appearance-settings";
import { useElementWidth } from "../../hooks/use-element-width";
import { readerColumnWidthPx } from "./column-width";
import type { ReaderGoalDivider } from "./goal-divider";
import { landsOnParagraphTop } from "./jump-landing";
import { markupHeadingLevelOf } from "./markup-headings";
import Paragraph, {
	type GlossaryRangeProp,
	type HighlightRange,
	type LinkRangeProp,
	type ParagraphWordEntry,
} from "./paragraph";
import { renderFigures } from "./reader-figure";
import type { ReaderFigureData } from "./reader-figures";
import {
	isOnTopEdge,
	listItemOf,
	offsetFromTop,
	scrollOntoTopEdge,
	TOP_EDGE_SLACK_PX,
	whenStill,
} from "./top-edge";
import { useAnchorHold } from "./use-anchor-hold";
import { useFontLoadCount } from "./use-font-load-count";
import { useValueWhenIdle } from "./use-value-when-idle";
import type { JumpOptions, ReaderViewHandle } from "./view-types";
import { cancelAnyActiveLongPress, useWordGestures } from "./word-gestures";

// ─── Module-level singletons ─────────────────────────────────────────────────

// Stable empty-entries fallback so memoized Paragraph doesn't bust on every
// render for entry-less paragraphs (e.g. headings).
const EMPTY_ENTRIES: readonly ParagraphWordEntry[] = [];

// Fine-scroll tuning (see scheduleFineScroll).
const FINE_SCROLL_MOUNT_FRAME_BUDGET = 10;
const FINE_SCROLL_STABILITY_TIMEOUT_MS = 4000;
const INIT_SETTLE_COOLDOWN_MS = 500;
// A scroll end closer than this to the previous one is a layout clamp (content
// height changing by a pixel under a new highlight, the soft keyboard), not the
// reader moving. Well under one line of text.
const MIN_SETTLE_SCROLL_PX = 4;

// Locate the alignment target within `container`: the word's span, or the
// heading it starts. The paragraph-bounded fallback ensures a stale saved
// position doesn't leak into the wrong paragraph.
function findAlignmentSpan(
	container: HTMLElement,
	wordIdx: number,
	paragraphStartWord: number,
	paragraphEndWord: number,
): HTMLElement | null {
	const exact = container.querySelector<HTMLElement>(`span[data-word="${wordIdx}"]`);
	if (exact) return exact;
	let best: HTMLElement | null = null;
	for (const span of container.querySelectorAll<HTMLElement>("span[data-word]")) {
		const w = Number.parseInt(span.dataset.word ?? "", 10);
		if (
			Number.isNaN(w) ||
			w < 0 ||
			w < paragraphStartWord ||
			w >= paragraphEndWord ||
			w > wordIdx
		) {
			continue;
		}
		if (!best || w > Number(best.dataset.word)) best = span;
	}
	return (
		best ?? container.querySelector<HTMLElement>(`[data-heading-word="${paragraphStartWord}"]`)
	);
}

/**
 * The first word at or below the container's top edge, a heading's included: the
 * word a settle saves, with its offset from the edge. Null if none.
 */
function topVisibleWord(container: HTMLElement): { word: number; offset: number } | null {
	const cutoffTop = container.getBoundingClientRect().top;
	let best = -1;
	let bestTop = Number.POSITIVE_INFINITY;
	let bestLeft = Number.POSITIVE_INFINITY;
	for (const span of container.querySelectorAll<HTMLElement>(
		"span[data-word], [data-heading-word]",
	)) {
		const rect = span.getBoundingClientRect();
		if (rect.top < cutoffTop - TOP_EDGE_SLACK_PX) continue;
		if (rect.top > bestTop || (rect.top === bestTop && rect.left >= bestLeft)) continue;
		const w = Number.parseInt(span.dataset.word ?? span.dataset.headingWord ?? "", 10);
		if (Number.isNaN(w) || w < 0) continue;
		best = w;
		bestTop = rect.top;
		bestLeft = rect.left;
	}
	return best < 0 ? null : { word: best, offset: bestTop - cutoffTop };
}

function wordOffsetFromTop(container: HTMLElement, word: number): number | null {
	const target = container.querySelector<HTMLElement>(
		`span[data-word="${word}"], [data-heading-word="${word}"]`,
	);
	return target && offsetFromTop(target, container);
}

interface ScrollSuppressRefs {
	suppressScrollEnd: React.RefObject<boolean>;
	suppressHighlight: React.RefObject<boolean>;
}

// Scrolls so the span at `wordIdx` (its paragraph's top, for a `headed` chapter
// start, which keeps the inline title on screen) lands flush at the top of the
// container, once VList has measured the paragraphs around it: fonts, then the
// span mounting, then its layout still for some frames (see whenStill), then
// one scrollBy. `onReady` fires after that scroll so the caller can reveal the text.
export function scheduleFineScroll(
	listHandle: VListHandle,
	container: HTMLElement,
	wordIdx: number,
	paragraphStartWord: number,
	paragraphEndWord: number,
	suppress: ScrollSuppressRefs,
	shouldHighlight: boolean,
	onReady?: () => void,
	smooth = false,
	headed = false,
): () => void {
	let mountAttempts = 0;
	let rafId = 0;
	let timeoutId = 0;
	let cancelled = false;
	let cancelSmooth: (() => void) | null = null;
	let cancelStill: (() => void) | null = null;

	const alignSpan = (span: HTMLElement) => {
		if (cancelled) return;
		const target = (headed && listItemOf(span, container)) || span;
		const delta = offsetFromTop(target, container);
		if (!isOnTopEdge(delta)) {
			suppress.suppressScrollEnd.current = true;
			if (shouldHighlight) suppress.suppressHighlight.current = true;
			if (!smooth) listHandle.scrollBy(scrollOntoTopEdge(delta));
			else cancelSmooth = smoothScrollBy(listHandle, scrollOntoTopEdge(delta));
		}
		onReady?.();
	};

	const waitForStability = (span: HTMLElement) => {
		const align = () => {
			cancelStill?.();
			clearTimeout(timeoutId);
			if (!cancelled) alignSpan(span);
		};
		// Only for a page that gets no frames at all (a hidden tab): cleared on the
		// first one, so at a frame a second it can't align before the layout is still.
		timeoutId = window.setTimeout(align, FINE_SCROLL_STABILITY_TIMEOUT_MS);
		rafId = requestAnimationFrame(() => clearTimeout(timeoutId));
		cancelStill = whenStill(
			() => `${container.scrollHeight}:${span.getBoundingClientRect().top}`,
			align,
		);
	};

	const awaitMount = () => {
		if (cancelled) return;
		const span = findAlignmentSpan(container, wordIdx, paragraphStartWord, paragraphEndWord);
		if (span) {
			waitForStability(span);
			return;
		}
		if (mountAttempts++ < FINE_SCROLL_MOUNT_FRAME_BUDGET) {
			rafId = requestAnimationFrame(awaitMount);
		} else {
			// Span never mounted (stale offset outside DOM after the fallback failed).
			// Fire onReady anyway so callers don't leave the reader hidden forever.
			onReady?.();
		}
	};

	const start = () => {
		if (cancelled) return;
		rafId = requestAnimationFrame(awaitMount);
	};

	if (document.fonts) {
		void document.fonts.ready.then(start);
	} else {
		start();
	}

	return () => {
		cancelled = true;
		cancelSmooth?.();
		cancelStill?.();
		if (rafId) cancelAnimationFrame(rafId);
		if (timeoutId) clearTimeout(timeoutId);
	};
}

const SMOOTH_SCROLL_MS = 250;
// Covers a key or button scroll up to its settle: the scroll end comes 150 ms after it.
const READER_SCROLL_WINDOW_MS = 1000;

/** VList only exposes scrollBy(offset), no behavior arg, so ease out by hand. Returns a cancel.
 *  Jumps at once when motion is reduced (OS setting or e-ink mode). */
function smoothScrollBy(listHandle: VListHandle, delta: number): () => void {
	if (isMotionReduced()) {
		listHandle.scrollBy(delta);
		return () => {};
	}
	const startTime = performance.now();
	let applied = 0;
	let rafId = 0;
	const tick = (now: number) => {
		const t = Math.min(1, (now - startTime) / SMOOTH_SCROLL_MS);
		const target = delta * (1 - (1 - t) ** 3);
		if (target !== applied) listHandle.scrollBy(target - applied);
		applied = target;
		if (t < 1) rafId = requestAnimationFrame(tick);
	};
	rafId = requestAnimationFrame(tick);
	return () => cancelAnimationFrame(rafId);
}

// While following speech, the spoken line may wander this far down the
// screen before the view moves, and lands this far down when it does.
const FOLLOW_BAND_TOP = 0.1;
// Below this the line would slide under the read-aloud bar.
const FOLLOW_BAND_BOTTOM = 0.65;
const FOLLOW_LANDING = 0.3;
// Headings render without word spans, so a spoken heading word is followed by
// the first body word after it.
const FOLLOW_LOOKAHEAD_WORDS = 20;

function findFollowSpan(container: HTMLElement, wordIdx: number): HTMLElement | null {
	for (let w = wordIdx; w <= wordIdx + FOLLOW_LOOKAHEAD_WORDS; w++) {
		const span = container.querySelector<HTMLElement>(`span[data-word="${w}"]`);
		if (span) return span;
	}
	return null;
}

// ─── Skeleton loading lines ──────────────────────────────────────────────────
const skeletonLines = Array.from({ length: 40 }, (_, i) => ({
	width: `${60 + ((i * 17) % 35)}%`,
	marginBottom: i % 4 === 3 ? "20px" : "10px",
}));

const ReaderSkeleton: React.FC<{ style?: React.CSSProperties }> = ({ style }) => (
	<div
		style={{
			padding: "16px 20px",
			height: "100%",
			overflow: "hidden",
			maxWidth: "var(--reader-column, none)",
			marginInline: "auto",
			...style,
		}}
	>
		{skeletonLines.map((lineStyle, i) => (
			// biome-ignore lint/suspicious/noArrayIndexKey: static style array, index is stable
			<div key={i} className="reader-skeleton-line" style={lineStyle} />
		))}
	</div>
);

// ─── Component ───────────────────────────────────────────────────────────────

export interface ScrollViewProps {
	paragraphs: string[];
	/** Word index of each paragraph's first word. */
	paragraphStartWords: number[];
	/** Canonical WordIndex entries sliced per paragraph for span rendering. */
	entriesByParagraph: ParagraphWordEntry[][];
	/** Binary-search helper: paragraph index whose start word is ≤ targetWord. */
	findParagraphIndexForWord: (targetWord: number) => number;
	initialWord: number;
	/** The reader's current word: what a reflow lands back on, so it always matches what is saved. */
	getAnchorWord: () => number | null;

	// Appearance
	fontSize: number;
	fontFamily: string; // a FONT_FAMILIES value (db column is plain text)
	isBold: boolean;
	lineSpacing: number;
	margin: number;
	textSpacing: TextSpacing;
	textAlign: TextAlign;
	showActiveWordUnderline: boolean;
	/** HTML `lang` for the list; picks the hyphenation dictionary under justify. */
	lang: string;

	// Active highlight + per-paragraph annotation data (passed straight to <Paragraph>).
	/** Active word index (-1 to hide). */
	activeWord: number;
	highlightsByParagraph: Map<number, HighlightRange[]> | undefined;
	glossaryByParagraph: Map<number, GlossaryRangeProp[]> | undefined;
	linksByParagraph: Map<number, LinkRangeProp[]> | undefined;
	discussionByParagraph?: Map<number, { count: number; onTap: () => void }>;
	/** Today's reading-goal divider and the paragraph it closes. */
	goalDivider?: ReaderGoalDivider;
	/** Paragraph index → chapter title rendered as an inline header above it. */
	chapterHeadingByParagraph?: Map<number, string>;
	chapterStartParagraphs?: ReadonlySet<number>;
	/** Paragraph index → the book format's out-of-band heading level. */
	headingLevelByParagraph?: Map<number, number> | null;
	/** Paragraph index → body images rendered above it. */
	figuresByParagraph?: Map<number, ReaderFigureData[]>;
	/** Body images anchored past the last word, rendered after the last paragraph. */
	trailingFigures?: ReaderFigureData[];
	selectionRange: { startWord: number; endWord: number } | null;

	// Word interaction
	onWordTap: (offset: number, text: string) => void;
	onWordLongPress: (offset: number) => void;
	onWordLongPressDrag: (offset: number) => void;
	onWordMouseDragStart: (offset: number, ev: PointerEvent) => void;

	// Scroll-driven side effects routed back to parent (word units)
	/** `isAtEnd`: scrolled to the very bottom, where the viewport-top word is not the reading position.
	 *  `hasMoved`: false when the view moved less than MIN_SETTLE_SCROLL_PX since the last scroll end. */
	onPositionSettle: (word: number, isAtEnd: boolean, hasMoved: boolean) => void; // handleScrollEnd → final saved word
	onInitialActiveOffset: (word: number) => void; // fires once on initial scroll, sets highlight without saving
	onProgressChange: (word: number, isAtEnd: boolean) => void; // continuous during scroll
	onHighlightClear: () => void; // scroll started → hide highlight (parent decides on NO_HIGHLIGHT optimization)
	onHideProgressBar: () => void; // scroll started (and not scrubbing) → hide bar
	onTap: (e: MouseEvent) => void; // any click inside the container

	// Selection-during-scroll: parent hands these in so handlers re-sync drag handles
	isSelecting: boolean;
	syncSelectionHandles: () => void;

	/**
	 * Optional element appended after the last paragraph inside the VList.
	 * Used by the reader to render `<NextChapterFooter />` for serial chapters;
	 * null/undefined for standalone books.
	 */
	footer?: React.ReactNode;

	// Lets handleScroll skip onHideProgressBar while a scrub gesture is in-flight
	isScrubbingRef: React.RefObject<boolean>;
	/** A drag along the progress bar is in progress: stay dimmed until it ends. */
	isScrubbing: boolean;
}

const ScrollView = forwardRef<ReaderViewHandle, ScrollViewProps>(function ScrollView(
	{
		paragraphs,
		paragraphStartWords,
		entriesByParagraph,
		findParagraphIndexForWord,
		initialWord,
		getAnchorWord,
		fontSize,
		fontFamily,
		isBold,
		lineSpacing,
		margin,
		textSpacing,
		textAlign,
		showActiveWordUnderline,
		lang,
		activeWord,
		highlightsByParagraph,
		glossaryByParagraph,
		linksByParagraph,
		discussionByParagraph,
		goalDivider,
		chapterHeadingByParagraph,
		chapterStartParagraphs,
		headingLevelByParagraph,
		figuresByParagraph,
		trailingFigures,
		selectionRange,
		onWordTap,
		onWordLongPress,
		onWordLongPressDrag,
		onWordMouseDragStart,
		onPositionSettle,
		onInitialActiveOffset,
		onProgressChange,
		onHighlightClear,
		onHideProgressBar,
		onTap,
		isSelecting,
		syncSelectionHandles,
		isScrubbingRef,
		isScrubbing,
		footer,
	},
	ref,
) {
	const listRef = useRef<VListHandle>(null);
	const containerRef = useRef<HTMLDivElement>(null);
	useWordGestures(containerRef, {
		onWordTap,
		onWordLongPress,
		onWordLongPressDrag,
		onWordMouseDragStart,
	});

	// Whether the initial scroll-to-position has happened
	const didInitialScrollRef = useRef(false);

	// Suppresses the handleScrollEnd that fires after the programmatic
	// scrollToIndex on first render - prevents overwriting the precise
	// saved position with whatever word happens to be at the top.
	const suppressNextScrollEndRef = useRef(false);

	// Suppresses handleScroll from clearing activeOffset after a
	// programmatic jump (search, chapter). Without this the scroll
	// event fires *after* setActiveOffset and wipes the highlight.
	const suppressScrollHighlightClearRef = useRef(false);

	// Keeps the skeleton visible until the initial fine-scroll has landed, so the
	// user never sees VList reconcile heights mid-scroll. Flipped by onReady from
	// scheduleFineScroll. Only applies to the first open (jumps use the VList live).
	const [isInitialScrollReady, setIsInitialScrollReady] = useState(false);
	// Mirror of isInitialScrollReady for synchronous reads inside handlers that
	// fire before React commits state. handleScrollEnd uses it to ignore the
	// post-initial-scroll scrollend(s) so opening a book doesn't trigger a
	// save (which would bump `lastRead` and re-broadcast the row as updated).
	const initialSettledRef = useRef(false);
	// Cooldown window for straggler scrollends from the init scroll sequence
	// (scrollToIndex + alignSpan's scrollBy each fire one; suppressNextScrollEndRef
	// is single-shot), for an open the anchor hold does not cover. Without this the
	// second scrollend saves a top-of-viewport word that's often off-by-one from the seed.
	const initialScrollDoneAtRef = useRef<number | null>(null);
	const settledOffsetRef = useRef<number | null>(null);
	const settledTopRef = useRef<{ word: number; offset: number } | null>(null);
	// Wrap-affecting settings also belong in page mode's layoutKey and its chunk
	// measure deps (page-view/index.tsx, chunk-content.tsx).
	// Set from the first scroll event to the scroll end.
	const isScrollingRef = useRef(false);
	const readerScrollUntilRef = useRef(0);
	const align = effectiveTextAlign(
		textAlign,
		useElementWidth(containerRef) - 2 * margin,
		fontSize,
		textSpacing.letter,
	);
	const fontLoads = useValueWhenIdle(
		useFontLoadCount(readerFontFace(fontFamily)),
		() => isScrollingRef.current,
	);
	const anchorHold = useAnchorHold({
		listRef,
		containerRef,
		layoutKey: `${fontSize}|${fontFamily}|${isBold}|${fontLoads}|${lineSpacing}|${margin}|${textSpacingKey(textSpacing)}|${align}|${lang}`,
		getAnchorWord,
		findParagraphIndexForWord,
		findWordSpan: (word, idx) => {
			const container = containerRef.current;
			if (!container) return null;
			const start = paragraphStartWords[idx] ?? 0;
			const end = paragraphStartWords[idx + 1] ?? Number.POSITIVE_INFINITY;
			return findAlignmentSpan(container, word, start, end);
		},
		isHeadedParagraphStart: (word, idx) =>
			!!chapterHeadingByParagraph?.has(idx) && paragraphStartWords[idx] === word,
		isInitialScrollSettled: () => initialSettledRef.current,
		cancelViewScrolls: () => {
			jumpCleanupRef.current?.();
			jumpCleanupRef.current = null;
		},
		// The open's, a jump's or a follow's suppressed scroll end may still be due; the
		// reader's scroll would take its place and go unsaved.
		onReaderInput: () => {
			suppressNextScrollEndRef.current = false;
			suppressScrollHighlightClearRef.current = false;
		},
	});
	// A jump or an open's align that scrolls nothing (the view is already there,
	// or clamped at the end of the book) gets no scroll end to clear the suppress
	// flags; without this the next real scroll would be swallowed and not saved.
	const jumpScrolledRef = useRef(false);
	const jumpCheckFrameRef = useRef(0);
	useEffect(() => () => cancelAnimationFrame(jumpCheckFrameRef.current), []);
	const clearIfJumpDidNotScroll = useCallback(() => {
		cancelAnimationFrame(jumpCheckFrameRef.current);
		jumpCheckFrameRef.current = requestAnimationFrame(() => {
			jumpCheckFrameRef.current = requestAnimationFrame(() => {
				if (jumpScrolledRef.current) return;
				suppressNextScrollEndRef.current = false;
				suppressScrollHighlightClearRef.current = false;
			});
		});
	}, []);
	const { onInitialScrollSettled, holdAnchor } = anchorHold;
	const markInitialSettled = useCallback(
		(alignedWord: number | null) => {
			initialSettledRef.current = true;
			setIsInitialScrollReady(true);
			onInitialScrollSettled();
			// VList keeps measuring paragraphs it mounts after the open; none of that
			// is the reader moving, so the saved word holds until their own input,
			// which a cooldown would swallow. Not at the start of the book: there a
			// cover or title loading in late is meant to push the text down.
			if (alignedWord !== null) {
				holdAnchor(alignedWord);
				jumpScrolledRef.current = false;
				clearIfJumpDidNotScroll();
			} else initialScrollDoneAtRef.current = performance.now();
		},
		[onInitialScrollSettled, holdAnchor, clearIfJumpDidNotScroll],
	);

	// Cleanup for the in-flight initial scroll. Hoisted out of the init effect
	// so that effect re-runs don't cancel the scroll mid-flight and leave the
	// skeleton stuck. Only fires on unmount.
	const initialScrollCleanupRef = useRef<(() => void) | null>(null);
	useEffect(() => () => initialScrollCleanupRef.current?.(), []);

	/** Align the word at `wordIdx` flush with the container top (see scheduleFineScroll).
	 *  Paragraph-bounded so the fallback can't leak into a neighboring paragraph. */
	const fineScrollTo = useCallback(
		(wordIdx: number, shouldHighlight: boolean, onReady?: () => void, smooth = false) => {
			if (!listRef.current || !containerRef.current) return undefined;
			const idx = findParagraphIndexForWord(wordIdx);
			const startWord = paragraphStartWords[idx] ?? 0;
			const endWord = paragraphStartWords[idx + 1] ?? Number.POSITIVE_INFINITY;
			return scheduleFineScroll(
				listRef.current,
				containerRef.current,
				wordIdx,
				startWord,
				endWord,
				{
					suppressScrollEnd: suppressNextScrollEndRef,
					suppressHighlight: suppressScrollHighlightClearRef,
				},
				shouldHighlight,
				onReady,
				smooth,
				// The same target the anchor hold keeps, so an open lands once.
				!!chapterHeadingByParagraph?.has(idx) && startWord === wordIdx,
			);
		},
		[findParagraphIndexForWord, paragraphStartWords, chapterHeadingByParagraph],
	);

	// ── Initial scroll to saved position ──────────────────────────────────
	useEffect(() => {
		if (didInitialScrollRef.current) return;
		// Wait for refs + data. If content is loaded but paragraph list is empty
		// (malformed book), reveal the empty reader rather than staying hidden.
		if (!listRef.current) return;
		if (paragraphs.length === 0) {
			// Terminal: mark initial scroll done so a later paragraphs update
			// doesn't re-enter this effect and jerk an already-revealed reader.
			didInitialScrollRef.current = true;
			markInitialSettled(null);
			return;
		}

		const target = initialWord;
		if (target === 0) {
			didInitialScrollRef.current = true;
			markInitialSettled(null);
			return;
		}

		didInitialScrollRef.current = true;

		const idx = findParagraphIndexForWord(target);
		suppressNextScrollEndRef.current = true;
		suppressScrollHighlightClearRef.current = true;
		listRef.current.scrollToIndex(idx, { align: "start" });
		onInitialActiveOffset(target);

		initialScrollCleanupRef.current =
			fineScrollTo(target, true, () => markInitialSettled(target)) ?? null;
	}, [
		paragraphs,
		initialWord,
		findParagraphIndexForWord,
		fineScrollTo,
		onInitialActiveOffset,
		markInitialSettled,
	]);

	// ── Imperative jumpTo (chapter / search / highlight-list) ─────────────
	// Visual scroll only: parent has already updated active/progress/last/saved
	// via its jumpToWord wrapper before calling this.
	// A jump lands in two steps: scrollToIndex on estimated paragraph heights,
	// then VList's correction once they are measured (plus the fine align).
	// Hiding the text behind a skeleton until both are done shows one move
	// instead of two; a dimmed text would still show both.
	const jumpCleanupRef = useRef<(() => void) | null>(null);
	useEffect(() => () => jumpCleanupRef.current?.(), []);
	const wrapperRef = useRef<HTMLDivElement>(null);
	const hasLandedRef = useRef(true);
	const isScrubbingLatest = useRef(isScrubbing);
	isScrubbingLatest.current = isScrubbing;
	const hideUntilLanded = useCallback(() => {
		hasLandedRef.current = false;
		wrapperRef.current?.classList.add("reader-jump-landing");
	}, []);
	const revealLanded = useCallback(() => {
		hasLandedRef.current = true;
		if (!isScrubbingLatest.current) {
			wrapperRef.current?.classList.remove("reader-jump-landing");
		}
	}, []);
	useEffect(() => {
		if (!isScrubbing && hasLandedRef.current) {
			wrapperRef.current?.classList.remove("reader-jump-landing");
		}
	}, [isScrubbing]);

	useImperativeHandle(ref, () => {
		const jumpTo: ReaderViewHandle["jumpTo"] = (
			wordIdx,
			{ highlight = true, fine = false, smooth = false }: JumpOptions = {},
		) => {
			if (!listRef.current) return;
			anchorHold.release("programmatic");
			jumpCleanupRef.current?.();
			jumpCleanupRef.current = null;
			cancelAnimationFrame(jumpCheckFrameRef.current);
			jumpScrolledRef.current = false;
			suppressNextScrollEndRef.current = true;
			if (highlight) suppressScrollHighlightClearRef.current = true;
			const idx = findParagraphIndexForWord(wordIdx);
			const isParagraphStart = paragraphStartWords[idx] === wordIdx;
			// Held like an open: VList measures the paragraphs around the target for
			// frames after it lands, and none of that is the reader moving. Not at the
			// start of the book or before a paragraph's leading figures, which a late
			// image is meant to push down.
			const hasLeadingFigures = isParagraphStart && !!figuresByParagraph?.get(idx)?.length;
			const holdLanding = () => {
				if (wordIdx !== 0 && !hasLeadingFigures) anchorHold.holdAnchor(wordIdx);
			};
			if (!fine) {
				if (!smooth) hideUntilLanded();
				listRef.current.scrollToIndex(idx, { align: "start" });
				if (
					landsOnParagraphTop({
						isParagraphStart,
						hasChapterHeading: !!chapterHeadingByParagraph?.has(idx),
						opensChapter: !!chapterStartParagraphs?.has(idx),
						hasLeadingFigures,
					})
				) {
					let frame = requestAnimationFrame(() => {
						frame = requestAnimationFrame(() => {
							revealLanded();
							clearIfJumpDidNotScroll();
							holdLanding();
						});
					});
					jumpCleanupRef.current = () => {
						cancelAnimationFrame(frame);
						revealLanded();
					};
					return;
				}
			}
			const landed = () => {
				revealLanded();
				clearIfJumpDidNotScroll();
				holdLanding();
			};
			const cancel = fineScrollTo(wordIdx, highlight, landed, smooth);
			if (!cancel) {
				landed();
				return;
			}
			jumpCleanupRef.current = () => {
				cancel();
				revealLanded();
			};
		};
		return {
			jumpTo,
			// The reader's keys and page buttons scroll through here.
			scrollBy(pixels) {
				anchorHold.release("reader");
				readerScrollUntilRef.current = performance.now() + READER_SCROLL_WINDOW_MS;
				listRef.current?.scrollBy(pixels);
			},
			isReaderScrolling() {
				return performance.now() < readerScrollUntilRef.current || anchorHold.isReaderInput();
			},
			followWord(wordIdx) {
				const list = listRef.current;
				const container = containerRef.current;
				// Let a re-anchor land on the spoken word first; the next word follows from there.
				if (!list || !container || anchorHold.isSettling()) return false;
				// The reader is moving the list (a drag, an autoscroll): its settle decides (LESE-60).
				if (anchorHold.isReaderInput()) return false;
				const span = findFollowSpan(container, wordIdx);
				if (!span) {
					jumpTo(wordIdx, { highlight: false, smooth: true });
					return true;
				}
				const box = container.getBoundingClientRect();
				const top = span.getBoundingClientRect().top - box.top;
				if (top >= box.height * FOLLOW_BAND_TOP && top <= box.height * FOLLOW_BAND_BOTTOM) {
					return false;
				}
				anchorHold.release("programmatic");
				jumpCleanupRef.current?.();
				suppressNextScrollEndRef.current = true;
				suppressScrollHighlightClearRef.current = true;
				// At the end of the book the list cannot move, no scroll end fires, and the
				// flags would swallow the reader's next real scroll.
				jumpScrolledRef.current = false;
				const delta = top - box.height * FOLLOW_LANDING;
				jumpCleanupRef.current = smoothScrollBy(list, delta);
				clearIfJumpDidNotScroll();
				return false;
			},
		};
	}, [
		findParagraphIndexForWord,
		fineScrollTo,
		chapterHeadingByParagraph,
		chapterStartParagraphs,
		figuresByParagraph,
		paragraphStartWords,
		hideUntilLanded,
		revealLanded,
		clearIfJumpDidNotScroll,
		anchorHold,
	]);

	const isScrolledToEnd = useCallback(() => {
		const list = listRef.current;
		return !!list && list.scrollOffset + list.viewportSize >= list.scrollSize - 1;
	}, []);

	// ── Scroll handler - hide highlight + update progress bar ──────────────
	const handleScroll = useCallback(
		(scrollOffset: number) => {
			jumpScrolledRef.current = true;
			isScrollingRef.current = true;
			anchorHold.noteScroll();
			// Cancel any pending long-press - user is scrolling, not selecting
			cancelAnyActiveLongPress();

			// Hide highlight while scrolling, except for jumps and VList re-measuring (after open, re-anchor).
			const doneAt = initialScrollDoneAtRef.current;
			const isReconciling =
				anchorHold.isPending() ||
				(doneAt !== null && performance.now() - doneAt < INIT_SETTLE_COOLDOWN_MS);
			if (!suppressScrollHighlightClearRef.current && !isReconciling) {
				onHighlightClear();
			}
			// Hide progress bar - user is scrolling normally, not scrubbing
			// Scrolls caused by a jump (a scrub, search, chapter) are not the user
			// scrolling, so the bar they came from stays open.
			const isJumpScroll = suppressNextScrollEndRef.current || !hasLandedRef.current;
			if (!isScrubbingRef.current && !isReconciling && !isJumpScroll) onHideProgressBar();
			// Update the progress bar live. findItemIndex maps the current scroll
			// pixel offset to a paragraph index, which we convert to a word offset.
			// Skip during init scroll / cooldown so VList reconciliation micro-scrolls
			// don't flip userMovedRef in the parent and trigger an unmount-flush save.
			if (
				initialSettledRef.current &&
				!isReconciling &&
				listRef.current &&
				paragraphStartWords.length > 0
			) {
				const idx = Math.min(
					listRef.current.findItemIndex(scrollOffset),
					paragraphStartWords.length - 1,
				);
				onProgressChange(paragraphStartWords[idx] ?? 0, isScrolledToEnd());
			}
			// Re-sync handle positions when scrolling during selection
			if (isSelecting) {
				requestAnimationFrame(() => syncSelectionHandles());
			}
		},
		[
			paragraphStartWords,
			isSelecting,
			syncSelectionHandles,
			isScrubbingRef,
			onHighlightClear,
			onHideProgressBar,
			onProgressChange,
			isScrolledToEnd,
			anchorHold,
		],
	);

	// ── Scroll end - find top-of-container word + save position ──────────
	const settleScroll = useCallback(() => {
		isScrollingRef.current = false;
		// Recorded on every scroll end, including the ignored ones below, so the
		// next comparison is against where the view last came to rest.
		const offset = listRef.current?.scrollOffset ?? null;
		const prevOffset = settledOffsetRef.current;
		settledOffsetRef.current = offset;
		const container = containerRef.current;
		const top = container ? topVisibleWord(container) : null;
		const prevTop = settledTopRef.current;
		settledTopRef.current = top;
		if (suppressNextScrollEndRef.current) {
			suppressNextScrollEndRef.current = false;
			suppressScrollHighlightClearRef.current = false;
			return;
		}
		if (anchorHold.isPending()) return;
		if (!initialSettledRef.current) return;
		const doneAt = initialScrollDoneAtRef.current;
		if (doneAt !== null && performance.now() - doneAt < INIT_SETTLE_COOLDOWN_MS) return;
		if (!listRef.current || !container || !top) return;

		// By content first: VList's compensation for paragraphs measured above
		// moves scrollTop while the text stays where it was.
		const prevTopNow = prevTop && wordOffsetFromTop(container, prevTop.word);
		const hasMoved =
			prevTop && prevTopNow != null
				? Math.abs(prevTopNow - prevTop.offset) >= MIN_SETTLE_SCROLL_PX
				: prevOffset === null ||
					offset === null ||
					Math.abs(offset - prevOffset) >= MIN_SETTLE_SCROLL_PX;
		onPositionSettle(top.word, isScrolledToEnd(), hasMoved);
	}, [onPositionSettle, isScrolledToEnd, anchorHold]);

	const handleScrollEnd = useCallback(() => {
		try {
			settleScroll();
		} finally {
			anchorHold.noteScrollEnd();
		}
	}, [settleScroll, anchorHold]);

	// ── Show progress bar on any tap in the reading area ─────────────────
	// Native listener needed because VList's internal scroll container doesn't
	// propagate clicks through React's synthetic event system. On document, not
	// the wrapper: a click listener would make TalkBack read the whole text under
	// it as one node (see word-gestures.ts).
	// Like a word tap, it needs a press of its own before the click: an
	// accessibility activation (no pointerdown) leaves the chrome alone.
	useEffect(() => {
		// The full-width wrapper, so a click beside the text column counts too.
		const isInside = (target: EventTarget | null) =>
			target instanceof Node && !!wrapperRef.current?.contains(target);
		let isPressed = false;
		const onPointerDown = (e: PointerEvent) => {
			isPressed = isInside(e.target);
		};
		const onPointerCancel = () => {
			isPressed = false;
		};
		const onDocumentClick = (e: MouseEvent) => {
			if (!isPressed || !isInside(e.target)) return;
			isPressed = false;
			onTap(e);
		};
		document.addEventListener("pointerdown", onPointerDown);
		document.addEventListener("pointercancel", onPointerCancel);
		document.addEventListener("click", onDocumentClick);
		return () => {
			document.removeEventListener("pointerdown", onPointerDown);
			document.removeEventListener("pointercancel", onPointerCancel);
			document.removeEventListener("click", onDocumentClick);
		};
	}, [onTap]);

	return (
		// VList is always mounted so refs populate and the initial-scroll
		// effect can run. Opacity+pointer-events (not visibility) so VList
		// still lays out and measures (visibility:hidden can skip that on
		// some engines, which would break findAlignmentSpan). Skeleton is
		// overlaid on top until the fine-scroll onReady fires.
		<div ref={wrapperRef} style={{ position: "relative", height: "100%" }}>
			<div
				ref={containerRef}
				className="reader-scroll-content"
				lang={lang}
				style={
					{
						height: "100%",
						maxWidth: `${readerColumnWidthPx(fontSize, margin)}px`,
						margin: "0 auto",
						opacity: isInitialScrollReady ? 1 : 0,
						transition: "opacity 0.12s ease-out",
						pointerEvents: isInitialScrollReady ? "auto" : "none",
						"--reader-line-height": String(lineSpacing),
						...(isBold && { "--reader-font-weight": "700" }),
						...textSpacingVars(textSpacing),
						...textAlignVars(align),
					} as React.CSSProperties
				}
			>
				<VList
					ref={listRef}
					style={{
						height: "100%",
						padding: `0 ${margin}px`,
						paddingBottom: "calc(52px + var(--safe-bottom))",
						fontSize: `${fontSize}px`,
						fontFamily: readerFontStack(fontFamily),
					}}
					onScroll={handleScroll}
					onScrollEnd={handleScrollEnd}
				>
					{paragraphs.map((text, i) => (
						<Paragraph
							key={i.toString()}
							text={text}
							entries={entriesByParagraph[i] ?? EMPTY_ENTRIES}
							activeWord={activeWord}
							highlights={highlightsByParagraph?.get(i)}
							glossaryRanges={glossaryByParagraph?.get(i)}
							links={linksByParagraph?.get(i)}
							discussion={discussionByParagraph?.get(i)}
							goalDivider={goalDivider?.paragraphIndex === i ? goalDivider.divider : undefined}
							chapterHeading={chapterHeadingByParagraph?.get(i)}
							headingLevel={markupHeadingLevelOf(headingLevelByParagraph, i)}
							figures={figuresByParagraph?.get(i)}
							selectionRange={selectionRange}
							showActiveWordUnderline={showActiveWordUnderline}
						/>
					))}
					{renderFigures(trailingFigures)}
					{footer}
				</VList>
			</div>
			<div className="reader-jump-skeleton" aria-hidden>
				<ReaderSkeleton style={{ height: "100%" }} />
			</div>
			{!isInitialScrollReady && (
				<ReaderSkeleton
					style={{
						position: "absolute",
						inset: 0,
						background: "var(--background)",
					}}
				/>
			)}
		</div>
	);
});

export default ScrollView;

export { ReaderSkeleton };
