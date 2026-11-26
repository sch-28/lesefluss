import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { HANDLE_V_PAD, placeToolbar } from "@/pages/reader/toolbar-position";
import type { Highlight } from "@/services/db/schema";
import type { SelectionEdge, WordSelection } from "../input/selection";
import type { WordSpan } from "../layouts/layout";
import type { LayoutView } from "./use-layout-view";

const HANDLE_H_HALF = 22;

export type MarksView = Pick<LayoutView, "rectsFor" | "decorations" | "input" | "onMoved">;

/** The selection's words without those a highlight already tints, as the classic reader paints it. */
export function selectionSpans(
	words: WordSelection,
	highlights: readonly Pick<Highlight, "startWord" | "endWord">[],
): WordSpan[] {
	const spans: WordSpan[] = [];
	let from = words.start;
	const over = highlights
		.filter((h) => h.endWord >= words.start && h.startWord <= words.end)
		.sort((a, b) => a.startWord - b.startWord);
	for (const h of over) {
		if (h.startWord > from) spans.push({ start: from, end: h.startWord });
		from = Math.max(from, h.endWord + 1);
	}
	if (from <= words.end) spans.push({ start: from, end: words.end + 1 });
	return spans;
}

/** Page layout keeps the pages beside the shown one laid out: only rects inside the book's box are on screen. */
const onScreen = (rects: DOMRect[], box: DOMRect) =>
	rects.filter(
		(r) => r.right > box.left && r.left < box.right && r.bottom > box.top && r.top < box.bottom,
	);

function placeHandle(el: HTMLElement | null, rect: DOMRect | undefined, edge: SelectionEdge) {
	if (!el) return;
	el.style.display = rect ? "block" : "none";
	if (!rect) return;
	el.style.left = `${(edge === "start" ? rect.left : rect.right) - HANDLE_H_HALF}px`;
	el.style.top = `${rect.top - HANDLE_V_PAD}px`;
	el.style.setProperty("--bar-height", `${rect.height}px`);
}

/**
 * The selection's tint, its two handles and its toolbar, kept on its words
 * through scrolls, page turns and resizes. `isOnScreen` places them anew and
 * is false once none of its words are on screen.
 */
export function useSelectionMarks(
	view: MarksView,
	hostRef: RefObject<HTMLElement | null>,
	words: WordSelection,
	highlights: readonly Highlight[] | undefined,
	toolbarRef: RefObject<HTMLElement | null>,
) {
	const startRef = useRef<HTMLDivElement>(null);
	const endRef = useRef<HTMLDivElement>(null);
	const { rectsFor, decorations } = view;

	useEffect(() => {
		decorations.set("selection", selectionSpans(words, highlights ?? []));
	}, [decorations, words, highlights]);
	useEffect(() => () => decorations.set("selection", []), [decorations]);

	const visible = (span: WordSpan) => {
		const box = hostRef.current?.getBoundingClientRect();
		return box ? onScreen(rectsFor(span), box) : [];
	};
	const place = () => {
		const rects = visible({ start: words.start, end: words.end + 1 });
		placeHandle(
			startRef.current,
			visible({ start: words.start, end: words.start + 1 })[0],
			"start",
		);
		placeHandle(endRef.current, visible({ start: words.end, end: words.end + 1 }).at(-1), "end");
		const toolbar = toolbarRef.current;
		if (!toolbar) return rects.length > 0;
		toolbar.style.visibility = rects.length > 0 ? "" : "hidden";
		if (rects.length > 0) placeToolbar(toolbar, rects[0], rects[rects.length - 1]);
		return rects.length > 0;
	};
	const placeRef = useRef(place);
	placeRef.current = place;
	const isOnScreen = useCallback(() => placeRef.current(), []);

	// biome-ignore lint/correctness/useExhaustiveDependencies: new words are placed at once, not on the next move
	useLayoutEffect(() => {
		placeRef.current();
		const place = () => placeRef.current();
		let frame = 0;
		// Page layout re-pages in its ResizeObserver and moves by transform, firing no scroll: place again the frame after.
		const later = () => {
			place();
			cancelAnimationFrame(frame);
			frame = requestAnimationFrame(() => (frame = requestAnimationFrame(place)));
		};
		const stopMoved = view.onMoved(later);
		window.addEventListener("scroll", place, { capture: true, passive: true });
		window.addEventListener("resize", later);
		return () => {
			cancelAnimationFrame(frame);
			stopMoved();
			window.removeEventListener("scroll", place, { capture: true });
			window.removeEventListener("resize", later);
		};
	}, [view, words]);

	const handle = (edge: SelectionEdge, ref: RefObject<HTMLDivElement | null>) => (
		<div
			ref={ref}
			className={`selection-handle selection-handle--${edge}`}
			style={{ display: "none" }}
			data-testid={`selection-handle-${edge}`}
			onPointerDown={(event) => view.input.grab(edge, event.nativeEvent)}
		/>
	);
	return {
		handles: (
			<>
				{handle("start", startRef)}
				{handle("end", endRef)}
			</>
		),
		isOnScreen,
	};
}
