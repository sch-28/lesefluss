import { useEffect, useRef } from "react";
import type { PageDrawing } from "../pages/marks/page-drawing";
import type { PageRenderer } from "../pages/page-renderer";
import type { PageNav } from "./layout-views/pages";
import { drawingSpot } from "./page-drawings-list";

let asked: { bookId: string; page: number } | null = null;

/** The page whose drawings the reader wants to see once the book's pages are open; null forgets it. */
export function askForPage(next: typeof asked) {
	asked = next;
}

/** Browses to the page asked for while the book was read as text; the saved position stays. */
export function useAskedPage(
	bookId: string,
	view: PageNav | null,
	drawing: PageDrawing,
	pages: PageRenderer | null,
) {
	const latest = useRef({ view, drawing, pages });
	latest.current = { view, drawing, pages };
	const isOpen = !!view;
	const { loaded } = drawing.marks;
	useEffect(() => {
		if (!isOpen || asked?.bookId !== bookId) return;
		const { page } = asked;
		asked = null;
		void loaded
			.then(() => drawingSpot(latest.current.drawing, latest.current.pages, page))
			.then((spot) => latest.current.view?.jumpTo(page, spot));
	}, [bookId, isOpen, loaded]);
}
