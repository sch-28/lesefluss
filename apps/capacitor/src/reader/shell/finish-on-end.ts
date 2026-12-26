import { useEffect } from "react";
import type { SaveSource } from "@/test-hooks/reader";
import type { PositionController } from "../position/types";
import type { BookFinish } from "./book-finish";
import type { PagePositions } from "./layout-views/page-positions";
import type { LayoutView } from "./use-layout-view";

/** The user reading on: never a browse, a jump, a scrub or a restored place. */
const READING_SOURCES = new Set<SaveSource>(["settle", "auto-scroll", "rsvp", "read-aloud"]);

/** Whether a move read the book's end. `isAtEnd` is what the move shows: for a settle or auto-scroll
 * the last words on screen or the last page, for RSVP and the voice their word. */
export function readsEnd(source: SaveSource, isBrowsing: boolean, isAtEnd: boolean): boolean {
	return isAtEnd && !isBrowsing && READING_SOURCES.has(source);
}

/** A text book: a settle or auto-scroll with its last words on screen, or RSVP or the voice on its last word. */
export function useFinishOnReadEnd(
	finish: BookFinish,
	controller: PositionController | undefined,
	view: LayoutView | null,
	wordCount: number,
) {
	const { byReading } = finish;
	useEffect(() => {
		if (!controller || !view || wordCount === 0) return;
		return controller.subscribe((word, source) => {
			const oneWord = source === "rsvp" || source === "read-aloud";
			const shownLast = oneWord ? word : (view.api.visibleWords()?.last ?? -1);
			if (readsEnd(source, controller.browseAnchor() !== null, shownLast >= wordCount - 1))
				byReading();
		});
	}, [controller, view, wordCount, byReading]);
}

/** In the strip, a settle on the last page; Page view's taps (LESE-339) and opening a one-page book (LESE-414.1) finish nothing. */
export function useFinishOnLastPage(
	finish: BookFinish,
	controller: PositionController | undefined,
	positions: PagePositions | null,
	view: "strip" | "pages",
) {
	const { byReading } = finish;
	useEffect(() => {
		if (view !== "strip" || !controller || !positions || positions.pageCount === 0) return;
		const last = positions.pageCount - 1;
		if (last === 0) return;
		return controller.subscribe((word, source) => {
			if (readsEnd(source, controller.browseAnchor() !== null, positions.pageOf(word) >= last))
				byReading();
		});
	}, [view, controller, positions, byReading]);
}
