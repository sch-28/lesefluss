import type { PageRotation } from "@lesefluss/core";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { toast } from "@/components/toast";
import {
	addPageMark,
	getPageMarksByBook,
	setPageMarkDeleted,
	updatePageMark,
} from "@/services/db/queries/page-marks";
import { DEFAULT_DRAW_STYLE, type DrawStyle, DrawStyleSchema } from "./mark-model";
import { createMarksStore, type MarkResult, type MarksIO } from "./marks-store";
import type { PageDrawing } from "./page-drawing";

const STYLE_KEY = "lesefluss:draw-style";

const DB_MARKS: MarksIO = {
	load: getPageMarksByBook,
	add: addPageMark,
	update: updatePageMark,
	setDeleted: (id, deleted) => setPageMarkDeleted(id, deleted),
};

const REFUSALS: Record<Exclude<MarkResult, "done">, string> = {
	"page-full": "This page holds as many marks as it can. Erase some to add more.",
	"book-full": "This book holds as many marks as it can. Erase some to add more.",
};
const refused = (result: Exclude<MarkResult, "done">) =>
	toast.warning(REFUSALS[result], { id: "page-marks-full" });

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
	const marks = useMemo(() => createMarksStore(bookId, io, refused), [bookId]);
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
		marks.closeNote();
		marks.pick(null);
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
			if (patch.tool && patch.tool !== style.tool) {
				marks.closeNote();
				marks.pick(null);
			}
			setStyleState(next);
			keepStyle(next);
		},
		toggleHidden() {
			marks.closeNote();
			marks.pick(null);
			setHidden((hidden) => !hidden);
		},
		undo: marks.undo,
		redo: marks.redo,
		reveal: () => setHidden(false),
	};
}
