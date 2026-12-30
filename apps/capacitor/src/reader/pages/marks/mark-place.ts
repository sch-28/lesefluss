import type { DrawSurface } from "./draw-surface";
import { unitsAt } from "./mark-coords";
import { type HitView, markAt } from "./mark-hit";
import { NOTE_WIDTH, type PageMark } from "./mark-model";
import type { NoteEditor } from "./marks-store";
import type { PageDrawing } from "./page-drawing";

type Point = { x: number; y: number };

/** Where a note's box lies on a marks layer, as its notes are drawn. */
export const NOTE_ID = "data-note-id";

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

/** A pressed page's client points as page units and px, and the marks shown on it. */
export function placeOf(drawing: PageDrawing, surface: DrawSurface) {
	const { rect } = surface;
	const shown = (at: Point) => ({
		x: (at.x - rect.left) / rect.width,
		y: (at.y - rect.top) / rect.height,
	});
	const units = (at: Point, isClamped = true) => {
		const fraction = shown(at);
		const point = unitsAt(
			isClamped ? { x: clamp01(fraction.x), y: clamp01(fraction.y) } : fraction,
			drawing.rotation,
		);
		return { x: Math.round(point.x), y: Math.round(point.y) };
	};
	const px = (at: Point) => ({ x: at.x - rect.left, y: at.y - rect.top });
	const view: HitView = {
		width: rect.width,
		height: rect.height,
		rotation: drawing.rotation,
		noteBox(id) {
			const note = surface.element.querySelector(`[${NOTE_ID}="${CSS.escape(id)}"]`);
			if (!note) return null;
			const box = note.getBoundingClientRect();
			return {
				left: box.left - rect.left,
				top: box.top - rect.top,
				right: box.right - rect.left,
				bottom: box.bottom - rect.top,
			};
		},
	};
	const marks = () => (drawing.isHidden ? [] : drawing.marks.marksOn(surface.page));
	return { units, px, view, marks };
}

type KeptNote = Extract<PageMark, { kind: "text" }>;

const editorOf = (note: KeptNote): NoteEditor => ({
	page: note.page,
	markId: note.id,
	geom: note.geom,
	text: note.text,
	style: { color: note.color, width: note.width },
});

/** Opens a kept note to rewrite. */
export const editNote = (drawing: PageDrawing, note: KeptNote) =>
	drawing.marks.openNote(editorOf(note));

/** The note a press at `first` writes: the kept one under it, else a new one there. */
export function noteAt(drawing: PageDrawing, surface: DrawSurface, first: Point): NoteEditor {
	const place = placeOf(drawing, surface);
	const hit = markAt(place.marks(), place.px(first), place.view);
	if (hit?.kind === "text") return editorOf(hit);
	const at = place.units(first);
	const { color, width } = drawing.style;
	return {
		page: surface.page,
		markId: null,
		geom: { x: at.x, y: at.y, w: NOTE_WIDTH },
		text: "",
		style: { color, width },
	};
}
