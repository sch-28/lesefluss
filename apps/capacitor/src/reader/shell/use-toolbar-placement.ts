import { type RefObject, useLayoutEffect } from "react";
import { placeToolbar } from "@/pages/reader/toolbar-position";
import type { WordSelection } from "../input/selection";
import type { WordSpan } from "../layouts/layout";

/** Keeps the selection toolbar at its words through scrolls, resizes and rotations. */
export function useToolbarPlacement(
	ref: RefObject<HTMLElement | null>,
	words: WordSelection,
	rectsFor: (span: WordSpan) => DOMRect[],
): void {
	useLayoutEffect(() => {
		const place = () => {
			const el = ref.current;
			const rects = rectsFor({ start: words.start, end: words.end + 1 });
			if (el && rects.length > 0) placeToolbar(el, rects[0], rects[rects.length - 1]);
		};
		let frame = 0;
		// Page layout re-pages in its ResizeObserver and moves by transform, firing no scroll: place again the frame after.
		const onResize = () => {
			place();
			cancelAnimationFrame(frame);
			frame = requestAnimationFrame(() => (frame = requestAnimationFrame(place)));
		};
		place();
		window.addEventListener("scroll", place, { capture: true, passive: true });
		window.addEventListener("resize", onResize);
		return () => {
			cancelAnimationFrame(frame);
			window.removeEventListener("scroll", place, { capture: true });
			window.removeEventListener("resize", onResize);
		};
	}, [ref, words, rectsFor]);
}
