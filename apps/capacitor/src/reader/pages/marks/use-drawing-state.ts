import type { PageOptions } from "@lesefluss/core";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { toast } from "@/components/toast";
import { DB_MARKS } from "./db-marks";
import type { PageMark } from "./mark-model";
import { createMarksStore, type MarkResult, type MarksIO } from "./marks-store";
import type { PageDrawing } from "./page-drawing";
import { useDrawStyle } from "./use-draw-style";

const REFUSALS: Record<Exclude<MarkResult, "done">, string> = {
	"page-full": "This page holds as many drawings as it can. Erase some to add more.",
	"book-full": "This book holds as many drawings as it can. Erase some to add more.",
};
const refused = (result: Exclude<MarkResult, "done">) =>
	toast.warning(REFUSALS[result], { id: "page-marks-full" });

/** The book's kept page options: their rotation, and whether its marks are hidden. */
export type BookPageOptions = { options: PageOptions; change(patch: Partial<PageOptions>): void };

/** The open book's marks and its drawing mode; `onStart` runs as the drawing begins. */
export function useDrawingState(
	bookId: string,
	pageOptions: BookPageOptions,
	onStart?: () => void,
	io: MarksIO = DB_MARKS,
): PageDrawing {
	// biome-ignore lint/correctness/useExhaustiveDependencies: one store per open book
	const marks = useMemo(() => createMarksStore(bookId, io, refused), [bookId]);
	useSyncExternalStore(marks.subscribe, marks.version);
	const [isOn, setOn] = useState(false);
	const { rotation = 0, marksHidden = false } = pageOptions.options;
	// Shown at once, before the kept option comes back; a change from another device replaces it.
	const [isHidden, setHidden] = useState(marksHidden);
	const [keptHidden, setKeptHidden] = useState(marksHidden);
	if (keptHidden !== marksHidden) {
		setKeptHidden(marksHidden);
		setHidden(marksHidden);
	}
	const hide = (next: boolean) => {
		if (next === isHidden) return;
		setHidden(next);
		pageOptions.change({ marksHidden: next });
	};
	const { style, change, lendText, giveBack } = useDrawStyle();
	const picked = style.tool === "select" ? marks.picked() : null;
	useEffect(() => () => marks.setLive(null), [marks]);
	const start = () => {
		onStart?.();
		setOn(true);
	};
	const done = useCallback(() => {
		marks.closeNote();
		marks.pick(null);
		marks.setLive(null);
		marks.forgetHistory();
		setOn(false);
		giveBack();
	}, [marks, giveBack]);
	return {
		marks,
		rotation,
		isOn,
		isHidden,
		style: picked ? { ...style, color: picked.color, width: picked.width } : style,
		canUndo: marks.canUndo(),
		canRedo: marks.canRedo(),
		start,
		startNote(note) {
			start();
			lendText();
			marks.openNote(note);
			hide(false);
		},
		done,
		setStyle(patch) {
			if (patch.tool && patch.tool !== style.tool) {
				marks.closeNote();
				marks.pick(null);
			}
			if (!picked || patch.tool) return change(patch);
			const next = { ...picked, ...patch } as PageMark;
			if (next.color !== picked.color || next.width !== picked.width) marks.change(picked, next);
		},
		toggleHidden() {
			marks.closeNote();
			marks.pick(null);
			hide(!isHidden);
		},
		undo: marks.undo,
		redo: marks.redo,
		reveal: () => hide(false),
	};
}
