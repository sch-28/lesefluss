import { useEffect } from "react";
import { hasOpenOverlay, isTypingTarget } from "@/commands/guard";
import type { PageDrawing } from "../pages/marks/page-drawing";

/** Escape ends drawing, Ctrl+Z/Y undo and redo, Delete removes the picked mark; a key an open overlay took is left to it. */
export function useDrawingKeys({
	isOn,
	done,
	undo,
	redo,
	marks,
}: Pick<PageDrawing, "isOn" | "done" | "undo" | "redo" | "marks">) {
	useEffect(() => {
		if (!isOn) return;
		const onKey = (event: KeyboardEvent) => {
			// A popover's own Escape has already closed it and unmounted by now, so hasOpenOverlay misses it.
			if (event.defaultPrevented) return;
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
}
