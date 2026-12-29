import { useEffect, useState } from "react";
import { useBackHandler } from "@/hooks/use-back-handler";
import type { Book } from "@/services/db/schema";
import type { PageDrawing } from "../pages/marks/page-drawing";
import { useDrawingState } from "../pages/marks/use-drawing-state";
import { onSuspend } from "./on-suspend";
import type { PageCommentControl } from "./page-comment-button";
import { useDrawingKeys } from "./use-drawing-keys";
import { usePageOptions } from "./use-page-options";

/**
 * The page reader's drawing mode. Starting it shows the chrome and puts a comment spot being
 * picked away; Back and Escape end it, and the keyboard's undo, redo and delete work in it.
 */
export function usePageDrawing(
	book: Book,
	fullscreen: { exit: () => void } | null,
	pageComment: PageCommentControl | null,
	pageCount: number,
): PageDrawing {
	// Hiding the marks is a page option, so it follows the book to other devices.
	const drawing = useDrawingState(book.id, usePageOptions(book), () => {
		fullscreen?.exit();
		if (pageComment?.isPlacing) pageComment.toggle();
	});
	useBackHandler(drawing.isOn, drawing.done);
	useDrawingKeys(drawing);
	const { marks } = drawing;
	useEffect(() => onSuspend(() => void marks.closeNote()), [marks]);
	const [dock, setDock] = useState<HTMLElement | null>(null);
	return { ...drawing, pageCount, dock, setDock };
}
