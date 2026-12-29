import type { PageRotation } from "@lesefluss/core";
import { createContext, useContext } from "react";
import type { DrawStyle } from "./mark-model";
import type { MarksStore, NoteEditor } from "./marks-store";

/**
 * Marks on the open book's pages and the drawing mode that adds them. While `isOn` the
 * pages take the drawing tools' presses instead of turns, taps, selections and comment spots.
 */
export type PageDrawing = {
	marks: MarksStore;
	/** Drawings past it, left by a longer file, are kept but not listed. */
	pageCount?: number;
	rotation: PageRotation;
	/** The phone's tools while they lie over the pages' foot, and the ref that sets it. */
	dock?: HTMLElement | null;
	setDock?(dock: HTMLElement | null): void;
	isOn: boolean;
	isHidden: boolean;
	isBlackDrawnLight?: boolean;
	/** The next drawing's; its colour and width are the picked mark's while Select has one. */
	style: DrawStyle;
	canUndo: boolean;
	canRedo: boolean;
	start(): void;
	/** Starts drawing with this note open; its text tool is for this drawing only. */
	startNote(note: NoteEditor): void;
	done(): void;
	/** While Select has a mark picked, a colour or width changes that mark and not the next drawing. */
	setStyle(patch: Partial<DrawStyle>): void;
	toggleHidden(): void;
	undo(): void;
	redo(): void;
	/** Shows the marks again once a new one is made while they were hidden. */
	reveal(): void;
};

export const PageDrawingContext = createContext<PageDrawing | null>(null);

/** Null outside a page book or PDF shown as pages. */
export const usePageDrawingContext = () => useContext(PageDrawingContext);

/** The drawing, only while it takes the pages' pointers. */
export function useActiveDrawing(): PageDrawing | null {
	const drawing = usePageDrawingContext();
	return drawing?.isOn ? drawing : null;
}
