import { type ComponentProps, type ReactNode, useEffect } from "react";
import { toast } from "@/components/toast";
import type AnnotationsSheet from "@/pages/reader/annotations-sheet";
import { getBook } from "@/services/db/queries/books";
import type { Book } from "@/services/db/schema";
import { openOriginal } from "@/services/originals";
import { setReaderView } from "@/services/reader-view";
import { useDrawingState } from "../pages/marks/use-drawing-state";
import { askForPage } from "./asked-page";
import { drawingsTab } from "./page-drawings-list";
import { usePageOptions } from "./use-page-options";

/** The path is read anew: a just-imported book's file lands after the reader may hold its row. */
async function isOriginalHere(bookId: string) {
	const path = (await getBook(bookId))?.filePath;
	return !!path && (await openOriginal(path)).size > 0;
}

async function showPage(bookId: string, page: number) {
	if (!(await isOriginalHere(bookId).catch(() => false))) {
		toast.info("This page is in the original PDF, which is not on this device.");
		return;
	}
	askForPage({ bookId, page });
	setReaderView(bookId, "pages");
}

/** A PDF read as text: its sheet lists the drawings on its pages too, and one opens there. */
export function TextDrawings({
	book,
	children,
}: {
	book: Book;
	children: (drawings: ComponentProps<typeof AnnotationsSheet>["drawings"]) => ReactNode;
}) {
	const drawing = useDrawingState(book.id, usePageOptions(book));
	// One left by pages that never opened would move a later opening.
	useEffect(() => askForPage(null), []);
	return children(drawingsTab(drawing, (page) => void showPage(book.id, page)));
}
