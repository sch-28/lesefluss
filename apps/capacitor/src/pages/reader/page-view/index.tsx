/**
 * PageView — paginated, e-ink-style page-turn reader with a sliding-window
 * chunk model so cross-chunk navigation is as smooth as within-chunk.
 *
 * Sliding window: at any time, up to 3 chunks are mounted side-by-side
 * (prev / current / next). The transform on the wrapper navigates through
 * all of them as one continuous translateX — there's no "swap and snap"
 * at chunk boundaries because the next chunk is already laid out alongside
 * the current one. After the user settles in a different chunk, we
 * re-anchor (the window slides), the now-far chunk unmounts, and the new
 * far chunk pre-mounts in the background. React reconciles by chunk-index
 * key, so chunks that remain in the new window keep their DOM intact (no
 * relayout cost).
 *
 * Each chunk is its own multicol container. Explicit pixel width/height
 * are required for `column-fill: auto` to overflow into horizontally-
 * stacked columns; chained `height: 100%` from IonContent has been seen
 * to be "indefinite" enough for some WebKit/Blink builds to fall back to
 * `column-fill: balance` and cram everything into one tall column.
 *
 * DOM layers:
 *   .page-view (outer) — horizontal padding for the reader margin
 *     .page-clip      — overflow:clip at exactly the column area, so CSS
 *                       columns overflowing past their host don't paint
 *                       into the padding region. clip, not hidden: a hidden
 *                       box is still a scroll container, and screen-reader
 *                       focus on off-page text would scroll it out of step
 *                       with the translateX
 *       .transform-wrapper — the element that gets translateX
 *         <ChunkContent>×N — absolutely-positioned chunks in the wrapper
 *
 * Positions are word indices. On page settle the first fully-visible word
 * span on the current page is the saved position.
 *
 * On a wide reader (SPREAD_MIN_WIDTH) a "page" is a two-page spread: each
 * chunk lays out two columns per page, and every page index, page count and
 * translateX steps by the page stride (see pageGeometry). Tap zones and the
 * saved position work on the whole spread, exactly as on a single page.
 */

import type React from "react";
import {
	forwardRef,
	useCallback,
	useEffect,
	useImperativeHandle,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { flushSync } from "react-dom";
import {
	effectiveTextAlign,
	readerFontFace,
	type TextAlign,
	type TextSpacing,
	textAlignVars,
	textSpacingKey,
	textSpacingVars,
} from "../../../hooks/use-appearance-settings";
import type { ReaderGoalDivider } from "../goal-divider";
import { LONG_PRESS_MS } from "../long-press";
import type {
	GlossaryRangeProp,
	HighlightRange,
	LinkRangeProp,
	ParagraphWordEntry,
} from "../paragraph";
import type { ReaderFigureData } from "../reader-figures";
import { useFontLoadCount } from "../use-font-load-count";
import { useValueWhenIdle } from "../use-value-when-idle";
import type { ReaderViewHandle } from "../view-types";
import { cancelAnyActiveLongPress, hasLongPressFiredFor, useWordGestures } from "../word-gestures";
import ChunkContent from "./chunk-content";
import {
	buildChunks,
	findChunkForWord,
	pageCountOf,
	pageGeometry,
	relativeOffsets,
	visibleWindow,
} from "./chunks";
import { findPageForWord, readFirstVisibleWord } from "./measurements";

// ─── Tuning ──────────────────────────────────────────────────────────────────
const TAP_THRESHOLD_PX = 8; // movement under this is a tap, not a swipe
const SWIPE_COMMIT_FRACTION = 0.22; // swipe must cross this fraction of a page's width to commit
const RUBBER_BAND_FACTOR = 0.4; // resistance at the absolute first/last page
const PAGE_TRANSITION_MS = 220;
/**
 * Room for the opened progress bar under every page, so opening it never covers a
 * line. Reserved for good, not on open: a re-flow on each tap would move the text.
 */
const PROGRESS_BAR_RESERVE = "4.75rem";
/**
 * A spread's room above and below its text, under the header and over the progress
 * bar. Less at the bottom: the columns break between lines, so the last line
 * usually stops short of the column's end and leaves the rest of the gap there.
 */
const SPREAD_PAD_TOP_PX = 32;
const SPREAD_PAD_BOTTOM_PX = 16;
const TAP_ZONE_FRACTION = 0.33; // left/right third of viewport
const DRAG_HOLD_MAX_MS = 2000; // a font-load re-anchor waits at most this long for a drag
// Without finger-follow there is no page to drag against, so a short flick must do.
const NO_FOLLOW_SWIPE_COMMIT_PX = 40;

// ─── Component ───────────────────────────────────────────────────────────────

export interface PageViewProps {
	paragraphs: string[];
	paragraphStartWords: number[];
	totalWords: number;
	initialWord: number;

	// Appearance
	fontSize: number;
	fontFamily: string;
	isBold: boolean;
	lineSpacing: number;
	margin: number;
	textSpacing: TextSpacing;
	textAlign: TextAlign;
	showActiveWordUnderline: boolean;
	/** HTML `lang` for the page columns; picks the hyphenation dictionary under justify. */
	lang: string;
	/** Off for e-ink, where a slide renders as a smear of ghosted frames. */
	animatePageTurns: boolean;
	/** Off for e-ink: the page stays put during a drag and a swipe turns it on release. */
	followFinger: boolean;

	// Active highlight + per-paragraph annotation data (passed to <Paragraph>).
	activeWord: number;
	entriesByParagraph: ParagraphWordEntry[][];
	highlightsByParagraph: Map<number, HighlightRange[]> | undefined;
	glossaryByParagraph: Map<number, GlossaryRangeProp[]> | undefined;
	linksByParagraph: Map<number, LinkRangeProp[]> | undefined;
	discussionByParagraph?: Map<number, { count: number; onTap: () => void }>;
	/** Today's reading-goal divider and the paragraph it closes. */
	goalDivider?: ReaderGoalDivider;
	/** Paragraph index → chapter title rendered as an inline header above it. */
	chapterHeadingByParagraph?: Map<number, string>;
	headingLevelByParagraph?: Map<number, number> | null;
	/** Paragraph index → body images rendered above it. */
	figuresByParagraph?: Map<number, ReaderFigureData[]>;
	/** Body images anchored past the last word. */
	trailingFigures?: ReaderFigureData[];
	selectionRange: { startWord: number; endWord: number } | null;
	isSelecting: boolean;

	// Word interaction
	onWordTap: (offset: number, text: string) => void;
	onWordLongPress: (offset: number) => void;
	onWordLongPressDrag: (offset: number) => void;
	onWordMouseDragStart: (offset: number, ev: PointerEvent) => void;
	onCancelSelection: () => void;

	// Position reporting (word units)
	onPositionSettle: (word: number) => void;
	onInitialActiveOffset: (word: number) => void;
	/**
	 * True while the page slides, follows a finger or waits to land (a chunk
	 * crossing, a relayout, a jump): word rects are stale then. False once it has
	 * landed, also after an instant turn that never reported true.
	 */
	onMotion?: (moving: boolean) => void;
	/** The column grid, for overlays that mark one page of a spread. */
	onColumns?: (columns: { stride: number; width: number }) => void;
	/** The page's or spread's outer width, margins included, so the reader's bars can sit on it. */
	onLayout?: (layout: { width: number; isSpread: boolean }) => void;
	onTap: () => void;
	/**
	 * Called when the user turns a page, so reader chrome can get out of the
	 * way. Page mode's counterpart to scroll mode hiding the progress bar as
	 * soon as the content starts moving.
	 */
	onHideProgressBar: () => void;
	/**
	 * A reader turn (tap, key, swipe release) is about to slide to another page,
	 * so read-aloud stops following before a spoken word can pull the view back.
	 * Not called for jumps or for the rubber-band at either end of the book.
	 */
	onTurnStart: () => void;

	/**
	 * Optional element overlaid at the bottom of the page area, visible only
	 * on the absolute last page of the book. Used by the reader to render
	 * `<NextChapterFooter />` for serial chapters. Positioned outside the
	 * transform wrapper so the page-chunk pagination math stays untouched.
	 */
	footer?: React.ReactNode;
}

const PageView = forwardRef<ReaderViewHandle, PageViewProps>(function PageView(
	{
		paragraphs,
		paragraphStartWords,
		entriesByParagraph,
		chapterHeadingByParagraph,
		headingLevelByParagraph,
		figuresByParagraph,
		trailingFigures,
		totalWords,
		initialWord,
		fontSize,
		fontFamily,
		isBold,
		lineSpacing,
		margin,
		textSpacing,
		textAlign,
		showActiveWordUnderline,
		lang,
		animatePageTurns,
		followFinger,
		activeWord,
		highlightsByParagraph,
		glossaryByParagraph,
		linksByParagraph,
		discussionByParagraph,
		goalDivider,
		selectionRange,
		isSelecting,
		onWordTap,
		onWordLongPress,
		onWordLongPressDrag,
		onWordMouseDragStart,
		onCancelSelection,
		onPositionSettle,
		onInitialActiveOffset,
		onMotion,
		onColumns,
		onLayout,
		onTap,
		onHideProgressBar,
		onTurnStart,
		footer,
	},
	ref,
) {
	const chunks = useMemo(
		() => buildChunks(paragraphs, paragraphStartWords, totalWords),
		[paragraphs, paragraphStartWords, totalWords],
	);

	// ── State ──────────────────────────────────────────────────────────────
	const [chunkIndex, setChunkIndex] = useState(() => findChunkForWord(chunks, initialWord));
	const [pageIndex, setPageIndex] = useState(0);
	const [chunkWidths, setChunkWidths] = useState<ReadonlyMap<number, number>>(() => new Map());
	// `available` is the width the reader could take. The view's own width derives
	// from it, so a breakpoint flip lays the columns out once, not again after the
	// view resizes to its new cap.
	const [viewport, setViewport] = useState<{ available: number; h: number } | null>(null);
	const [isReady, setIsReady] = useState(false);
	// Neighbour chunks mount only after the current page has painted: column
	// layout is the reader's costliest step, and slow devices felt it on open
	// and on every chunk crossing.
	const [mountedChunks, setMountedChunks] = useState<ReadonlySet<number>>(() => new Set());
	const isReadyRef = useRef(false);
	const hasMountedRef = useRef(false);

	// ── Refs ───────────────────────────────────────────────────────────────
	const containerRef = useRef<HTMLDivElement>(null);
	const transformWrapperRef = useRef<HTMLDivElement>(null);
	useWordGestures(containerRef, {
		onWordTap,
		onWordLongPress,
		onWordLongPressDrag,
		onWordMouseDragStart,
	});
	const chunkRefs = useRef<Map<number, HTMLDivElement>>(new Map());
	const pendingTargetRef = useRef<number | null>(initialWord);
	// The word the visible page is anchored to. `pageIndex` alone is not enough
	// to survive a relayout: page N of a new column geometry holds different
	// text, so re-anchoring needs a word to land on again.
	const currentWordRef = useRef(initialWord);
	// The next landing is a page turn, so it reports the settled position.
	const settleOnLandRef = useRef(false);
	const animationTimeoutRef = useRef<number | null>(null);

	// Drag/swipe — refs not state, since pointermove updates at 60Hz.
	const dragRef = useRef<{
		originX: number;
		originY: number;
		originT: number;
		baseTranslate: number;
		isHorizontal: boolean | null;
		pointerId: number;
	} | null>(null);

	// Multi-touch guard: with two fingers down, per-finger pointer events would
	// otherwise route as independent taps — a two-finger tap turned two pages
	// (the second pointerup hit the `d === null` branch where dx=dy=dt=0 reads
	// as a tap). Any gesture that ever saw two concurrent pointers is discarded.
	const activePointerIdsRef = useRef(new Set<number>());
	// Pointers that went down while a landing was pending: their release is no tap.
	const ignoredPointerIdsRef = useRef(new Set<number>());
	const sawMultiTouchRef = useRef(false);

	// True while a CSS transition is in flight (set by animateTo, cleared on
	// completion). The transform-sync layout effect skips while this is true so
	// it doesn't yank the in-progress animation to a stop with `transition: none`.
	const isAnimatingRef = useRef(false);
	// Mirrors of animateTo's target + onDone so a new gesture mid-animation can
	// snap the visual to the target and synchronously commit the pending state
	// change (re-anchor / settle) — without these the timer would fire later
	// mid-drag and yank state out from under the user.
	const animationTargetRef = useRef<number | null>(null);
	const pendingOnDoneRef = useRef<(() => void) | null>(null);
	// Kept apart from the state commit above so a jump can drop it (see jumpAfterTurn).
	const pendingSettleRef = useRef<(() => void) | null>(null);
	// Set while a superseded turn's state commits: an unmeasured crossing then
	// lands without settling (the lander can run inside that very commit).
	const isDroppingSettleRef = useRef(false);

	// ── Derived ────────────────────────────────────────────────────────────
	const {
		width: viewWidth,
		margin: pageMargin,
		columnsPerPage,
		columnWidth,
		columnGap,
		columnStride,
		pageStride,
	} = pageGeometry(viewport?.available ?? 0, margin);
	const spreadWidth = Math.max(0, viewWidth - 2 * pageMargin);
	useEffect(() => {
		onColumns?.({ stride: columnStride, width: columnWidth });
	}, [onColumns, columnStride, columnWidth]);
	const isSpread = columnsPerPage === 2;
	const hasViewport = viewport !== null;
	useEffect(() => {
		if (hasViewport) onLayout?.({ width: viewWidth, isSpread });
	}, [onLayout, hasViewport, viewWidth, isSpread]);
	const padTop = isSpread ? SPREAD_PAD_TOP_PX : 0;
	const padBottom = isSpread ? SPREAD_PAD_BOTTOM_PX : 0;
	const pageHeight = viewport ? Math.max(0, viewport.h - padTop - padBottom) : 0;
	const align = effectiveTextAlign(textAlign, columnWidth, fontSize, textSpacing.letter);
	const isLayoutReady = columnWidth > 0 && pageHeight > 0;

	const fullWindow = useMemo(
		() => visibleWindow(chunkIndex, chunks.length),
		[chunkIndex, chunks.length],
	);
	const visibleIndices = useMemo(
		() => fullWindow.filter((idx) => idx === chunkIndex || mountedChunks.has(idx)),
		[fullWindow, chunkIndex, mountedChunks],
	);
	const isWindowComplete = visibleIndices.length === fullWindow.length;

	useEffect(() => {
		if (!isReady || isWindowComplete) return;
		// One frame for the current page to paint, then the rest in a later task.
		let timer: number | undefined;
		const frame = requestAnimationFrame(() => {
			timer = window.setTimeout(() => setMountedChunks(new Set(fullWindow)), 0);
		});
		return () => {
			cancelAnimationFrame(frame);
			if (timer !== undefined) window.clearTimeout(timer);
		};
	}, [isReady, isWindowComplete, fullWindow]);

	// A chunk occupies whole pages, so the next one starts on a page boundary even
	// when its last spread fills only the left column.
	const offsets = useMemo(() => {
		const pageSpans = new Map<number, number>();
		for (const [idx, width] of chunkWidths) {
			pageSpans.set(idx, pageCountOf(width, pageStride) * pageStride);
		}
		return relativeOffsets(visibleIndices, chunkIndex, pageSpans, pageStride);
	}, [visibleIndices, chunkIndex, chunkWidths, pageStride]);

	const currentChunkWidth = chunkWidths.get(chunkIndex);
	const currentPageCount = currentChunkWidth ? pageCountOf(currentChunkWidth, pageStride) : 1;

	// ── Transform writer (direct DOM, bypasses React for hot paths) ───────
	// Set transition FIRST so the upcoming transform change actually animates.
	const setTransform = useCallback((px: number, withTransition = false) => {
		const el = transformWrapperRef.current;
		if (!el) return;
		el.style.transition = withTransition ? `transform ${PAGE_TRANSITION_MS}ms ease` : "none";
		el.style.transform = `translateX(${px}px)`;
	}, []);

	const computeTransform = useCallback(
		(p = pageIndex) => -((offsets.get(chunkIndex) ?? 0) + p * pageStride),
		[offsets, chunkIndex, pageIndex, pageStride],
	);

	// ── Stable refs for parent callbacks (so layout effects don't churn) ──
	const onInitialActiveOffsetRef = useRef(onInitialActiveOffset);
	const onMotionRef = useRef(onMotion);
	onMotionRef.current = onMotion;
	const isMovingRef = useRef(false);
	const syncMotion = useCallback(() => {
		const moving =
			isAnimatingRef.current ||
			pendingTargetRef.current !== null ||
			dragRef.current?.isHorizontal === true;
		if (moving === isMovingRef.current) return;
		isMovingRef.current = moving;
		onMotionRef.current?.(moving);
	}, []);
	// Every commit: a landing or a state-driven turn ends motion inside one.
	useLayoutEffect(syncMotion);

	const onPositionSettleRef = useRef(onPositionSettle);
	useEffect(() => {
		onInitialActiveOffsetRef.current = onInitialActiveOffset;
		onPositionSettleRef.current = onPositionSettle;
	}, [onInitialActiveOffset, onPositionSettle]);

	// ── Viewport tracking ─────────────────────────────────────────────────
	useLayoutEffect(() => {
		const el = containerRef.current;
		if (!el) return;
		const parent = el.parentElement ?? el;
		const measure = () => {
			const h = el.getBoundingClientRect().height;
			const available = contentWidth(parent);
			setViewport((prev) =>
				prev && prev.available === available && prev.h === h ? prev : { available, h },
			);
		};
		measure();
		const ro = new ResizeObserver(measure);
		ro.observe(el);
		ro.observe(parent);
		return () => ro.disconnect();
	}, []);

	// ── Re-anchor on layout change ────────────────────────────────────────
	// Rotation and appearance changes reflow the columns, which invalidates
	// `pageIndex`. Re-arm the same pending-target mechanism mount and `jumpTo`
	// use so the lander below re-derives the page from the word the reader was
	// on. Post-mount the lander only calls `setPageIndex` (its callbacks are
	// gated on `isReadyRef`), so this cannot move the saved position.
	// A setting that changes how text wraps goes here, in the chunk measure deps
	// (chunk-content.tsx) and in scroll mode's layoutKey (scroll-view.tsx).
	const fontLoads = useValueWhenIdle(
		useFontLoadCount(readerFontFace(fontFamily)),
		() =>
			isAnimatingRef.current ||
			// Capped: a mouse released outside the window never clears the drag.
			(dragRef.current !== null && performance.now() - dragRef.current.originT < DRAG_HOLD_MAX_MS),
	);
	const layoutKey = `${viewWidth}x${pageHeight}|${columnsPerPage}|${fontSize}|${fontFamily}|${isBold}|${fontLoads}|${lineSpacing}|${margin}|${textSpacingKey(textSpacing)}|${align}|${lang}`;
	const lastLayoutKeyRef = useRef(layoutKey);
	useLayoutEffect(() => {
		if (lastLayoutKeyRef.current === layoutKey) return;
		lastLayoutKeyRef.current = layoutKey;
		if (!hasMountedRef.current) return;
		// Drop an in-flight page animation rather than letting it complete: its
		// settle callback closed over the pre-relayout page width, so firing it
		// against the reflowed DOM would read an unrelated word and persist it.
		if (animationTimeoutRef.current !== null) {
			window.clearTimeout(animationTimeoutRef.current);
			animationTimeoutRef.current = null;
		}
		isAnimatingRef.current = false;
		pendingOnDoneRef.current = null;
		pendingSettleRef.current = null;
		animationTargetRef.current = null;
		// A jump target that has not landed yet outranks the current anchor:
		// overwriting it here would silently revert a TOC or search jump.
		if (pendingTargetRef.current === null) pendingTargetRef.current = currentWordRef.current;
	}, [layoutKey]);

	// ── Chunk measurement callback ────────────────────────────────────────
	const handleChunkMeasure = useCallback((idx: number, width: number) => {
		setChunkWidths((prev) => {
			if (prev.get(idx) === width) return prev;
			const next = new Map(prev);
			next.set(idx, width);
			return next;
		});
	}, []);

	const registerChunkRef = useCallback((idx: number, el: HTMLDivElement | null) => {
		if (el) chunkRefs.current.set(idx, el);
		else chunkRefs.current.delete(idx);
	}, []);

	// ── Initial-mount / chunk-swap lander ─────────────────────────────────
	// Fires once the current chunk has been measured. Finds the page that
	// contains the pending target word, lands on it, reveals the view, and
	// emits the initial-active or position-settle callback.
	// `layoutKey` is a deliberate re-run trigger, not a value the body reads: a
	// reflow that keeps the column count identical leaves every other dependency
	// unchanged, and the re-anchor above would then arm a target nothing ever
	// consumes. Removing it silently breaks rotation and appearance re-anchoring.
	// biome-ignore lint/correctness/useExhaustiveDependencies: see above
	useLayoutEffect(() => {
		if (!isLayoutReady || !currentChunkWidth) return;
		const target = pendingTargetRef.current;
		if (target === null) return;
		const el = chunkRefs.current.get(chunkIndex);
		if (!el) return;
		// After a relayout the DOM has already reflowed but the measured width
		// still lags by one commit (the child's measure effect queues a state
		// update). Landing now would clamp against a stale page count, so wait
		// for the measurement to catch up instead of consuming the target.
		// The measure is normally on its way; asking for it here keeps a missed one
		// from leaving the target pending, which blocks all input.
		if (hasMountedRef.current && el.scrollWidth !== currentChunkWidth) {
			handleChunkMeasure(chunkIndex, el.scrollWidth);
			return;
		}
		pendingTargetRef.current = null;
		currentWordRef.current = target;
		const targetPage = findPageForWord(el, pageStride, currentPageCount, target);
		setPageIndex(targetPage);
		if (settleOnLandRef.current) {
			settleOnLandRef.current = false;
			const settled = readFirstVisibleWord(el, pageStride, targetPage, columnStride);
			if (settled !== null) {
				currentWordRef.current = settled;
				onPositionSettleRef.current(settled);
			}
		}
		if (!isReadyRef.current) {
			isReadyRef.current = true;
			setIsReady(true);
			if (!hasMountedRef.current) {
				hasMountedRef.current = true;
				onInitialActiveOffsetRef.current(target);
			} else {
				onPositionSettleRef.current(target);
			}
		}
		// A landing on the page already shown commits nothing more, so the
		// every-commit sync above (which saw the target pending) never runs again.
		syncMotion();
	}, [
		chunkIndex,
		currentChunkWidth,
		currentPageCount,
		isLayoutReady,
		pageStride,
		columnStride,
		layoutKey,
		syncMotion,
	]);

	// ── Transform sync ────────────────────────────────────────────────────
	// Runs whenever state that affects the resting transform changes (chunk
	// re-anchor, chunk-width measurement, viewport size). Keeps the wrapper's
	// translateX aligned with the current chunk + page without animation —
	// animation paths set the transform imperatively. Skipped during an
	// in-flight animation to avoid cancelling it.
	// `computeTransform` is intentionally omitted from deps — its identity
	// already changes whenever any of its inputs change, so listing both is
	// just noise.
	// biome-ignore lint/correctness/useExhaustiveDependencies: see above
	useLayoutEffect(() => {
		if (!isLayoutReady || isAnimatingRef.current) return;
		// A re-anchor is queued: `pageIndex` still describes the old geometry,
		// so painting it now would flash unrelated text before the lander
		// corrects it.
		if (pendingTargetRef.current !== null) return;
		setTransform(computeTransform());
	}, [chunkIndex, pageIndex, offsets, pageStride, isLayoutReady, setTransform]);

	// ── Animation primitives ──────────────────────────────────────────────
	/** Force the in-flight animation to its end-state synchronously: cancel the
	 *  timer, snap the wrapper to the animation's target, and run the pending
	 *  onDone via flushSync so React state catches up before the next gesture
	 *  reads it. Without this, starting a drag mid-animation would (a) snap
	 *  the wrapper from its current visual to a stale `computeTransform()` value
	 *  and (b) leave the original timer firing later, mid-drag — both visible
	 *  as "the previous animation re-triggers".
	 *
	 *  The snap and the flushSync target different completion paths:
	 *    - Within-chunk (onDone = settleAtPage): no PageView state change, so
	 *      the transform-sync layout effect doesn't re-fire. The snap IS what
	 *      positions the wrapper at the animation's intended end.
	 *    - Cross-chunk (onDone = re-anchor): `setChunkIndex` + `setPageIndex`
	 *      change state, transform-sync re-fires, and overwrites the snap with
	 *      the post-re-anchor value. The two values are visually equivalent
	 *      because the chunks reposition to compensate, so no visible jump. */
	const completeInFlightAnimation = useCallback(
		({ settle = true }: { settle?: boolean } = {}) => {
			if (!isAnimatingRef.current) return;
			if (animationTimeoutRef.current !== null) {
				window.clearTimeout(animationTimeoutRef.current);
				animationTimeoutRef.current = null;
			}
			isAnimatingRef.current = false;
			const target = animationTargetRef.current;
			animationTargetRef.current = null;
			if (target !== null && transformWrapperRef.current) {
				transformWrapperRef.current.style.transition = "none";
				transformWrapperRef.current.style.transform = `translateX(${target}px)`;
			}
			const done = pendingOnDoneRef.current;
			const settleTurn = pendingSettleRef.current;
			pendingOnDoneRef.current = null;
			pendingSettleRef.current = null;
			isDroppingSettleRef.current = !settle;
			try {
				if (done) flushSync(done);
			} finally {
				isDroppingSettleRef.current = false;
			}
			if (settle) settleTurn?.();
			// Its timer, which would have reported the stop, is cancelled, and a follow-up
			// move to the same page commits nothing.
			syncMotion();
		},
		[syncMotion],
	);

	/** Slides to `translatePx`, then commits `onDone` (state) and runs `onSettle`. */
	const animateTo = useCallback(
		(translatePx: number, onDone?: () => void, onSettle?: () => void) => {
			if (!animatePageTurns) {
				completeInFlightAnimation();
				setTransform(translatePx);
				onDone?.();
				onSettle?.();
				// The page changed although nothing moved: report it even when already still.
				syncMotion();
				if (!isMovingRef.current) onMotionRef.current?.(false);
				return;
			}
			if (animationTimeoutRef.current !== null) {
				window.clearTimeout(animationTimeoutRef.current);
			}
			isAnimatingRef.current = true;
			syncMotion();
			animationTargetRef.current = translatePx;
			pendingOnDoneRef.current = onDone ?? null;
			pendingSettleRef.current = onSettle ?? null;
			setTransform(translatePx, true);
			animationTimeoutRef.current = window.setTimeout(() => {
				animationTimeoutRef.current = null;
				isAnimatingRef.current = false;
				const done = pendingOnDoneRef.current;
				const settleTurn = pendingSettleRef.current;
				pendingOnDoneRef.current = null;
				pendingSettleRef.current = null;
				animationTargetRef.current = null;
				done?.();
				settleTurn?.();
				syncMotion();
			}, PAGE_TRANSITION_MS);
		},
		[setTransform, animatePageTurns, completeInFlightAnimation, syncMotion],
	);

	useEffect(
		() => () => {
			if (animationTimeoutRef.current !== null) {
				window.clearTimeout(animationTimeoutRef.current);
			}
		},
		[],
	);

	// ── Navigation ────────────────────────────────────────────────────────
	const settleAtPage = useCallback(
		(p: number, idx = chunkIndex) => {
			const el = chunkRefs.current.get(idx);
			if (!el) return;
			const w = readFirstVisibleWord(el, pageStride, p, columnStride);
			if (w === null) return;
			currentWordRef.current = w;
			onPositionSettle(w);
		},
		[chunkIndex, pageStride, columnStride, onPositionSettle],
	);

	const goToPage = useCallback(
		(p: number, { shouldSettle = true }: { shouldSettle?: boolean } = {}) => {
			if (!isLayoutReady) return;
			const clamped = Math.max(0, Math.min(currentPageCount - 1, p));
			if (shouldSettle) onTurnStart();
			setPageIndex(clamped);
			animateTo(
				computeTransform(clamped),
				undefined,
				shouldSettle ? () => settleAtPage(clamped) : undefined,
			);
		},
		[isLayoutReady, currentPageCount, animateTo, computeTransform, settleAtPage, onTurnStart],
	);

	/** Cross-chunk advance. The next chunk is already mounted next to the
	 *  current one, so the animation slides smoothly into it; on settle we
	 *  re-anchor (the layout effect above resets the transform to keep the
	 *  visual position constant while the chunk window shifts). */
	const crossToNeighbor = useCallback(
		(direction: 1 | -1) => {
			if (!isLayoutReady) return;
			const neighborIdx = chunkIndex + direction;
			if (neighborIdx < 0 || neighborIdx >= chunks.length) return;
			onTurnStart();
			const neighborOffset = offsets.get(neighborIdx);
			const neighborWidth = chunkWidths.get(neighborIdx);
			// A neighbour that is not mounted or measured yet (the turn came before
			// the deferred mount): make it current and let the lander find the page
			// holding its edge word once it has laid out.
			if (neighborOffset === undefined || neighborWidth === undefined) {
				const neighbor = chunks[neighborIdx];
				const edgeWord =
					direction === 1 ? neighbor.startWord : Math.max(neighbor.startWord, neighbor.endWord - 1);
				animateTo(computeTransform(), () => {
					pendingTargetRef.current = edgeWord;
					settleOnLandRef.current = !isDroppingSettleRef.current;
					setChunkIndex(neighborIdx);
				});
				return;
			}
			const neighborPages = pageCountOf(neighborWidth, pageStride);
			const targetPage = direction === 1 ? 0 : neighborPages - 1;
			const targetTranslate = -(neighborOffset + targetPage * pageStride);
			animateTo(
				targetTranslate,
				() => {
					setChunkIndex(neighborIdx);
					setPageIndex(targetPage);
				},
				() => settleAtPage(targetPage, neighborIdx),
			);
		},
		[
			isLayoutReady,
			chunkIndex,
			chunks,
			offsets,
			chunkWidths,
			pageStride,
			animateTo,
			computeTransform,
			settleAtPage,
			onTurnStart,
		],
	);

	// While a landing is pending, pageIndex describes the old geometry: a turn
	// from it would settle an unrelated word.
	const goNext = useCallback(() => {
		if (pendingTargetRef.current !== null) return;
		onHideProgressBar();
		if (pageIndex < currentPageCount - 1) goToPage(pageIndex + 1);
		else if (chunkIndex < chunks.length - 1) crossToNeighbor(1);
		else animateTo(computeTransform()); // snap back from rubber-band at end
	}, [
		pageIndex,
		currentPageCount,
		chunkIndex,
		chunks.length,
		goToPage,
		crossToNeighbor,
		animateTo,
		computeTransform,
		onHideProgressBar,
	]);
	const goNextRef = useRef(goNext);
	useLayoutEffect(() => {
		goNextRef.current = goNext;
	}, [goNext]);

	const goPrev = useCallback(() => {
		if (pendingTargetRef.current !== null) return;
		onHideProgressBar();
		if (pageIndex > 0) goToPage(pageIndex - 1);
		else if (chunkIndex > 0) crossToNeighbor(-1);
		else animateTo(computeTransform()); // snap back from rubber-band at start
	}, [
		pageIndex,
		chunkIndex,
		goToPage,
		crossToNeighbor,
		animateTo,
		computeTransform,
		onHideProgressBar,
	]);
	const goPrevRef = useRef(goPrev);
	useLayoutEffect(() => {
		goPrevRef.current = goPrev;
	}, [goPrev]);

	// ── Imperative jumpTo (chapter / search / highlight-list) ─────────────
	/** Moves to `wordIdx` without a settle; returns false (no turn is reported). */
	const moveTo = useCallback(
		(wordIdx: number, { onlyIfOffPage }: { onlyIfOffPage: boolean }) => {
			const targetChunk = findChunkForWord(chunks, wordIdx);
			// A landing still pending (a chunk swap, a relayout) takes the new target.
			if (pendingTargetRef.current !== null || targetChunk !== chunkIndex) {
				pendingTargetRef.current = wordIdx;
				if (targetChunk !== chunkIndex) setChunkIndex(targetChunk);
				return;
			}
			if (!isLayoutReady) return;
			const el = chunkRefs.current.get(chunkIndex);
			if (!el) return;
			const targetPage = findPageForWord(el, pageStride, currentPageCount, wordIdx);
			if (onlyIfOffPage && targetPage === pageIndex) return;
			// The parent already holds the target. A settle would report the page's
			// first word instead, and a real turn right after must not look like it.
			currentWordRef.current = wordIdx;
			goToPage(targetPage, { shouldSettle: false });
		},
		[chunks, chunkIndex, pageIndex, pageStride, currentPageCount, isLayoutReady, goToPage],
	);
	const moveToRef = useRef(moveTo);
	useLayoutEffect(() => {
		moveToRef.current = moveTo;
	}, [moveTo]);
	/** A jump supersedes a turn still sliding: the turn's page and chunk state is
	 *  committed, so the jump starts from where the view is, but its settle is
	 *  dropped. The parent already holds the jump's word, and a settle run now
	 *  would hand the position back to the turned page. The committed state is
	 *  seen only by the refreshed moveTo. */
	const jumpAfterTurn = useCallback(
		(wordIdx: number, onlyIfOffPage: boolean) => {
			completeInFlightAnimation({ settle: false });
			settleOnLandRef.current = false;
			moveToRef.current(wordIdx, { onlyIfOffPage });
		},
		[completeInFlightAnimation],
	);

	useImperativeHandle(
		ref,
		() => ({
			jumpTo(wordIdx) {
				jumpAfterTurn(wordIdx, false);
			},
			followWord(wordIdx) {
				jumpAfterTurn(wordIdx, true);
				return false;
			},
			// A key turn can arrive mid-animation. Finishing it first commits a
			// pending chunk crossing; the turn then runs against that new state,
			// which only the refreshed callbacks see.
			goNext: () => {
				completeInFlightAnimation();
				goNextRef.current();
			},
			goPrev: () => {
				completeInFlightAnimation();
				goPrevRef.current();
			},
		}),
		[jumpAfterTurn, completeInFlightAnimation],
	);

	// ── Pointer gestures ──────────────────────────────────────────────────
	const routeTap = (clientX: number): "prev" | "next" | "center" => {
		const r = containerRef.current?.getBoundingClientRect();
		if (!r || !isLayoutReady) return "center";
		const xWithinSpread = clientX - r.left - pageMargin;
		if (xWithinSpread < spreadWidth * TAP_ZONE_FRACTION) return "prev";
		if (xWithinSpread > spreadWidth * (1 - TAP_ZONE_FRACTION)) return "next";
		return "center";
	};

	const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
		if (!isLayoutReady) return;
		if (pendingTargetRef.current !== null) {
			ignoredPointerIdsRef.current.add(e.pointerId);
			return;
		}
		// An ignored mouse pointer released outside never reached pointer-up.
		ignoredPointerIdsRef.current.delete(e.pointerId);
		// Don't start a drag on the long-press handle hit-zone (selection extension wins).
		if ((e.target as HTMLElement | null)?.closest(".selection-handle")) return;
		activePointerIdsRef.current.add(e.pointerId);
		if (activePointerIdsRef.current.size >= 2) {
			sawMultiTouchRef.current = true;
			// A locked horizontal drag keeps its state — the extra finger must not
			// clobber it; anything else (pending tap) is cancelled.
			if (dragRef.current?.isHorizontal !== true) dragRef.current = null;
			return;
		}
		// If an animation is in flight, complete it (snap + commit pending state)
		// so the new gesture starts from a consistent visual + state baseline.
		completeInFlightAnimation();
		// A drag must reveal the neighbour, not empty space.
		if (!isWindowComplete) setMountedChunks(new Set(fullWindow));
		// Read the actual DOM transform so the drag follows the visible wrapper
		// position, not a stale closure-derived `computeTransform()`. After
		// completeInFlightAnimation + flushSync, this reflects the new state.
		// `?? 0` handles the cold-start case where the wrapper has never had a
		// transform set — by pointer-down time that's effectively impossible
		// (transform-sync runs at first layout), but keeping the fallback to a
		// numeric primitive avoids depending on a stale closure for `computeTransform()`.
		const baseTranslate = readDomTranslateX(transformWrapperRef.current) ?? 0;
		dragRef.current = {
			originX: e.clientX,
			originY: e.clientY,
			originT: e.timeStamp,
			baseTranslate,
			isHorizontal: null,
			pointerId: e.pointerId,
		};
	};

	const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
		const d = dragRef.current;
		if (!d || !isLayoutReady) return;
		if (e.pointerId !== d.pointerId) return;
		// This pointer's long-press started a selection; its movement extends it instead
		// of swiping. The drag state stays so pointerup still sees a long press, not a tap.
		if (d.isHorizontal === null && hasLongPressFiredFor(e.pointerId)) return;
		const dx = e.clientX - d.originX;
		const dy = e.clientY - d.originY;

		if (d.isHorizontal === null) {
			if (Math.abs(dx) < TAP_THRESHOLD_PX && Math.abs(dy) < TAP_THRESHOLD_PX) return;
			d.isHorizontal = Math.abs(dx) > Math.abs(dy);
			if (!d.isHorizontal) {
				dragRef.current = null;
				return;
			}
			cancelAnyActiveLongPress();
			syncMotion();
			if (isSelecting) onCancelSelection();
			(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
		}

		if (!followFinger) return;

		// Rubber-band only at the absolute book ends — within the chunk window
		// the user is free to drag into adjacent chunks at full 1:1 ratio.
		let effectiveDx = dx;
		const atAbsoluteStart = chunkIndex === 0 && pageIndex === 0 && dx > 0;
		const atAbsoluteEnd =
			chunkIndex === chunks.length - 1 && pageIndex === currentPageCount - 1 && dx < 0;
		if (atAbsoluteStart || atAbsoluteEnd) effectiveDx = dx * RUBBER_BAND_FACTOR;

		setTransform(d.baseTranslate + effectiveDx);
	};

	const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
		activePointerIdsRef.current.delete(e.pointerId);
		if (ignoredPointerIdsRef.current.delete(e.pointerId)) return;
		if (sawMultiTouchRef.current) {
			if (activePointerIdsRef.current.size === 0) sawMultiTouchRef.current = false;
			const locked = dragRef.current?.isHorizontal === true;
			if (!locked) {
				dragRef.current = null;
				return;
			}
			// A stray finger lifting must not abort the locked drag it left
			// alone on the way down; only the drag pointer's own release ends
			// it, falling through to the normal swipe commit below.
			if (e.pointerId !== dragRef.current?.pointerId) return;
		}
		const d = dragRef.current;
		dragRef.current = null;
		if (!isLayoutReady) return;

		const dx = d ? e.clientX - d.originX : 0;
		const dy = d ? e.clientY - d.originY : 0;
		const dt = d ? e.timeStamp - d.originT : 0;
		const wasHorizontalDrag = d?.isHorizontal === true;

		// A release that exceeded the long-press hold time is not a tap — the
		// long-press handler already fired and entered selection mode, so we
		// must not let the "tap-elsewhere dismisses selection" branch below
		// cancel the selection the user just created.
		const wasLongPress = dt >= LONG_PRESS_MS;
		const isTap =
			!wasHorizontalDrag &&
			!wasLongPress &&
			Math.abs(dx) < TAP_THRESHOLD_PX &&
			Math.abs(dy) < TAP_THRESHOLD_PX;
		if (isTap) {
			if (isSelecting) {
				onCancelSelection();
				return;
			}
			const zone = routeTap(e.clientX);
			if (zone === "prev") goPrev();
			else if (zone === "next") goNext();
			else onTap();
			return;
		}

		if (!wasHorizontalDrag) return;

		const threshold = followFinger
			? columnWidth * SWIPE_COMMIT_FRACTION
			: NO_FOLLOW_SWIPE_COMMIT_PX;
		if (dx <= -threshold) goNext();
		else if (dx >= threshold) goPrev();
		else animateTo(computeTransform()); // snap back to current page
	};

	const handlePointerCancel = (e: React.PointerEvent<HTMLDivElement>) => {
		activePointerIdsRef.current.delete(e.pointerId);
		ignoredPointerIdsRef.current.delete(e.pointerId);
		if (activePointerIdsRef.current.size === 0) sawMultiTouchRef.current = false;
		dragRef.current = null;
		if (!isLayoutReady) return;
		animateTo(computeTransform());
	};

	// ── Render ────────────────────────────────────────────────────────────
	// True when the user is on the very last page of the very last chunk.
	// Drives the optional `footer` overlay; the same boolean shape appears
	// inside `handlePointerMove` (rubber-band) but each usage owns its own
	// computation to keep pointer-handler closures from going stale.
	const isLastPage = chunkIndex === chunks.length - 1 && pageIndex === currentPageCount - 1;

	return (
		<div
			ref={containerRef}
			className="page-view"
			onPointerDown={handlePointerDown}
			onPointerMove={handlePointerMove}
			onPointerUp={handlePointerUp}
			onPointerCancel={handlePointerCancel}
			style={{
				position: "relative",
				height: `calc(100% - ${PROGRESS_BAR_RESERVE} - var(--safe-bottom))`,
				width: viewport ? `${viewWidth}px` : "100%",
				margin: "0 auto",
				padding: `${padTop}px ${pageMargin}px ${padBottom}px`,
				boxSizing: "border-box",
				touchAction: "pan-y",
				userSelect: "none",
				opacity: isReady ? 1 : 0,
				...({ "--reader-line-height": String(lineSpacing) } as React.CSSProperties),
				...(isBold && ({ "--reader-font-weight": "700" } as React.CSSProperties)),
				...textSpacingVars(textSpacing),
				...textAlignVars(align),
			}}
		>
			{/* page-clip: bounds the visible page area exactly to the column box.
			 *  Without this intermediary, .page-view's own clipping would be at
			 *  the padding edge — leaving a margin-px gap on each side where the
			 *  next/previous chunk would visibly bleed into the reader margin. */}
			<div
				className="page-clip"
				style={{ width: "100%", height: "100%", overflow: "clip", position: "relative" }}
			>
				{/* The transform wrapper. Pre-mounting the inner DOM is gated on
				 *  isLayoutReady — without real pixel dimensions, multicol does
				 *  expensive layout work for nothing and blocks the JS thread. */}
				{isLayoutReady && (
					<div
						ref={transformWrapperRef}
						style={{
							position: "absolute",
							left: 0,
							top: 0,
							width: "100%",
							height: "100%",
							willChange: "transform",
						}}
					>
						{visibleIndices.map((idx) => {
							const chunk = chunks[idx];
							if (!chunk) return null;
							// Pass the real activeWord only to the chunk that contains
							// it — others get -1 so taps don't re-render the entire window.
							const isActiveChunk = activeWord >= chunk.startWord && activeWord < chunk.endWord;
							return (
								<ChunkContent
									key={idx}
									chunkIndex={idx}
									chunk={chunk}
									paragraphs={paragraphs}
									paragraphStartWords={paragraphStartWords}
									entriesByParagraph={entriesByParagraph}
									chapterHeadingByParagraph={chapterHeadingByParagraph}
									headingLevelByParagraph={headingLevelByParagraph}
									figuresByParagraph={figuresByParagraph}
									trailingFigures={trailingFigures}
									leftOffset={offsets.get(idx) ?? 0}
									isOffscreen={idx !== chunkIndex}
									columnWidth={columnWidth}
									columnGap={columnGap}
									columnCount={columnsPerPage}
									pageHeight={pageHeight}
									fontSize={fontSize}
									fontFamily={fontFamily}
									isBold={isBold}
									fontLoads={fontLoads}
									lineSpacing={lineSpacing}
									textSpacing={textSpacing}
									textAlign={align}
									showActiveWordUnderline={showActiveWordUnderline}
									lang={lang}
									activeWord={isActiveChunk ? activeWord : -1}
									highlightsByParagraph={highlightsByParagraph}
									glossaryByParagraph={glossaryByParagraph}
									linksByParagraph={linksByParagraph}
									discussionByParagraph={discussionByParagraph}
									goalDivider={goalDivider}
									selectionRange={selectionRange}
									onMeasure={handleChunkMeasure}
									registerRef={registerChunkRef}
								/>
							);
						})}
					</div>
				)}
			</div>
			{/* End-of-book footer overlay (e.g. <NextChapterFooter /> for serials).
			 *  Lives outside the page-clip / transform wrapper so it doesn't move
			 *  with page swipes and doesn't perturb the chunk pagination math.
			 *  Visible only when the user is on the very last page. */}
			{footer != null && isLastPage && (
				<div
					style={{
						position: "absolute",
						left: 0,
						right: 0,
						bottom: "var(--safe-bottom)",
						pointerEvents: "auto",
					}}
				>
					{footer}
				</div>
			)}
		</div>
	);
});

export default PageView;

/** Width inside `el`'s padding and border, unrounded (clientWidth rounds to whole pixels). */
function contentWidth(el: HTMLElement): number {
	const style = window.getComputedStyle(el);
	const insets = ["paddingLeft", "paddingRight", "borderLeftWidth", "borderRightWidth"] as const;
	return insets.reduce(
		(w, side) => w - (Number.parseFloat(style[side]) || 0),
		el.getBoundingClientRect().width,
	);
}

/** Reads the current X-translate from a transformed element by parsing its
 *  computed matrix. Used to find the visual position when starting a gesture
 *  mid-animation — we can't use closure state because that's the animation's
 *  target, not where the wrapper actually is right now on screen. */
function readDomTranslateX(el: HTMLElement | null): number | null {
	if (!el) return null;
	const computed = window.getComputedStyle(el).transform;
	if (!computed || computed === "none") return null;
	const match = /^matrix(?:3d)?\(([^)]+)\)/.exec(computed);
	if (!match) return null;
	const parts = match[1].split(",").map((s) => Number.parseFloat(s.trim()));
	// matrix(a, b, c, d, tx, ty) → tx at index 4
	// matrix3d(...16 values...) → tx at index 12
	const tx = parts.length === 6 ? parts[4] : parts[12];
	return Number.isFinite(tx) ? tx : null;
}
