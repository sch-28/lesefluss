import { useEffect } from "react";
import { hasOpenOverlay, isTypingTarget } from "@/commands/guard";
import { useBackHandler } from "@/hooks/use-back-handler";
import type { Book } from "@/services/db/schema";
import type { PageDrawing } from "../pages/marks/page-drawing";
import { useDrawingState } from "../pages/marks/use-drawing-state";
import type { PageCommentControl } from "./page-comment-button";
import { usePageOptions } from "./use-page-options";

/**
 * The page reader's drawing mode. Starting it shows the chrome and puts a comment spot being
 * picked away; Back and Escape end it, and the keyboard's undo, redo and delete work in it.
 */
export function usePageDrawing(
	book: Book,
	fullscreen: { exit: () => void } | null,
	pageComment: PageCommentControl | null,
): PageDrawing {
	// Hiding the marks is a page option, so it follows the book to other devices.
	const drawing = useDrawingState(book.id, usePageOptions(book), () => {
		fullscreen?.exit();
		if (pageComment?.isPlacing) pageComment.toggle();
	});
	useBackHandler(drawing.isOn, drawing.done);
	const { isOn, done, undo, redo, marks } = drawing;
	useEffect(() => {
		if (!isOn) return;
		const onKey = (event: KeyboardEvent) => {
			if (isTypingTarget(event.target as Element | null) || hasOpenOverlay()) return;
			const isCommand = event.ctrlKey || event.metaKey;
			const key = event.key.toLowerCase();
			if (event.key === "Escape") done();
			else if (isCommand && key === "z") (event.shiftKey ? redo : undo)();
			else if (isCommand && key === "y") redo();
			else if ((event.key === "Delete" || event.key === "Backspace") && marks.picked())
				marks.remove([marks.picked()].flatMap((mark) => mark ?? []));
			else return;
			event.preventDefault();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [isOn, done, undo, redo, marks]);
	return drawing;
}
