import type { PageRotation } from "@lesefluss/core";
import { createContext, useContext } from "react";
import type { DrawStyle } from "./mark-model";
import type { MarksStore } from "./marks-store";

/**
 * Marks on the open book's pages and the drawing mode that adds them. While `isOn` the
 * pages take strokes instead of turns, taps, selections and comment spots.
 */
export type PageDrawing = {
	marks: MarksStore;
	rotation: PageRotation;
	isOn: boolean;
	isHidden: boolean;
	style: DrawStyle;
	canUndo: boolean;
	canRedo: boolean;
	start(): void;
	done(): void;
	setStyle(patch: Partial<DrawStyle>): void;
	toggleHidden(): void;
	undo(): void;
	redo(): void;
	/** A finished stroke, its points in the unturned page's units. */
	commit(page: number, pts: number[]): void;
};

export const PageDrawingContext = createContext<PageDrawing | null>(null);

/** Null outside a page book or PDF shown as pages. */
export const usePageDrawing = () => useContext(PageDrawingContext);

/** The drawing, only while it takes the pages' pointers. */
export function useActiveDrawing(): PageDrawing | null {
	const drawing = usePageDrawing();
	return drawing?.isOn ? drawing : null;
}
