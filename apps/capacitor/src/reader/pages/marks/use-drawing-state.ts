import type { PageRotation } from "@lesefluss/core";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { announce } from "@/pages/reader/reader-announcer";
import {
	addPageMark,
	getPageMarksByBook,
	setPageMarkDeleted,
} from "@/services/db/queries/page-marks";
import { DEFAULT_DRAW_STYLE, type DrawStyle, DrawStyleSchema } from "./mark-model";
import { createMarksStore, type MarksIO } from "./marks-store";
import type { PageDrawing } from "./page-drawing";

const STYLE_KEY = "lesefluss:draw-style";

const DB_MARKS: MarksIO = {
	load: getPageMarksByBook,
	add: addPageMark,
	setDeleted: (id, deleted) => setPageMarkDeleted(id, deleted),
};

/** The last tool, colour and width, kept on this device. */
function storedStyle(): DrawStyle {
	try {
		const parsed = DrawStyleSchema.safeParse(JSON.parse(localStorage.getItem(STYLE_KEY) ?? "null"));
		return parsed.success ? parsed.data : DEFAULT_DRAW_STYLE;
	} catch {
		return DEFAULT_DRAW_STYLE;
	}
}

function keepStyle(style: DrawStyle) {
	try {
		localStorage.setItem(STYLE_KEY, JSON.stringify(style));
	} catch {
		// without storage the next drawing starts from the default
	}
}

/** The open book's marks and its drawing mode; `onStart` runs as the drawing begins. */
export function useDrawingState(
	bookId: string,
	rotation: PageRotation,
	onStart?: () => void,
	io: MarksIO = DB_MARKS,
): PageDrawing {
	// biome-ignore lint/correctness/useExhaustiveDependencies: one store per open book
	const marks = useMemo(() => createMarksStore(bookId, io), [bookId]);
	useSyncExternalStore(marks.subscribe, marks.version);
	const [isOn, setOn] = useState(false);
	const [isHidden, setHidden] = useState(false);
	const [style, setStyleState] = useState(storedStyle);
	useEffect(() => () => marks.setLive(null), [marks]);
	const start = () => {
		onStart?.();
		setOn(true);
	};
	const done = useCallback(() => {
		marks.setLive(null);
		marks.forgetHistory();
		setOn(false);
	}, [marks]);
	return {
		marks,
		rotation,
		isOn,
		isHidden,
		style,
		canUndo: marks.canUndo(),
		canRedo: marks.canRedo(),
		start,
		done,
		setStyle(patch) {
			const next = { ...style, ...patch };
			setStyleState(next);
			keepStyle(next);
		},
		toggleHidden: () => setHidden((hidden) => !hidden),
		undo: marks.undo,
		redo: marks.redo,
		commit(page, pts) {
			if (pts.length < 2) return;
			if (!marks.add(page, style, { pts })) announce("This page holds as many marks as it can");
			setHidden(false);
		},
	};
}
