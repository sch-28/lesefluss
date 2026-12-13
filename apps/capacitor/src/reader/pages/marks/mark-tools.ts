import { TAP_SLOP_PX } from "../page-zones";
import { unitsAt } from "./mark-coords";
import { HIT_PX, type HitView, markAt, marksAt } from "./mark-hit";
import {
	type BoxKind,
	MAX_STROKE_POINTS,
	type MarkShape,
	NOTE_WIDTH,
	type PageMark,
	type StrokeKind,
} from "./mark-model";
import { movedShape } from "./mark-shapes";
import type { PageDrawing } from "./page-drawing";
import { simplifyStroke } from "./simplify";

type Point = { x: number; y: number };

/** The drawn page a press began on: its index, where it lies on screen, and its marks layer. */
export type DrawSurface = { page: number; rect: DOMRect; element: Element };

/** One press of the picked tool, from its start to its end; `show` runs once a frame. */
export type ToolGesture = {
	take(at: Point): void;
	show(): void;
	end(): void;
	cancel(): void;
};

/** Where a note's box lies on a marks layer, as its notes are drawn. */
export const NOTE_ID = "data-note-id";

/** A stroke stops growing here; what it kept is simplified down to `MAX_STROKE_POINTS` as it ends. */
const MAX_RAW_POINTS = MAX_STROKE_POINTS * 4;
/** A shape dragged shorter than this is a slip, not a shape. */
const MIN_SHAPE_PX = 6;
const NOTHING: ReadonlySet<string> = new Set();

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

function placeOf(drawing: PageDrawing, surface: DrawSurface) {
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

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

function strokeGesture(drawing: PageDrawing, surface: DrawSurface, kind: StrokeKind, first: Point) {
	const place = placeOf(drawing, surface);
	const { color, width } = drawing.style;
	const points: Point[] = [];
	const take = (at: Point) => {
		if (points.length <= MAX_RAW_POINTS) points.push(place.units(at));
	};
	take(first);
	const shapeOf = (pts: number[]): MarkShape => ({ kind, color, width, geom: { pts }, text: null });
	return {
		take,
		show() {
			const pts = points.flatMap((point) => [point.x, point.y]);
			drawing.marks.setLive({ page: surface.page, shape: shapeOf(pts), hides: NOTHING });
		},
		end() {
			const pts = simplifyStroke(points);
			if (pts.length < 2) return;
			drawing.marks.add(surface.page, shapeOf(pts));
			drawing.reveal();
		},
		cancel() {},
	};
}

function boxGesture(drawing: PageDrawing, surface: DrawSurface, kind: BoxKind, first: Point) {
	const place = placeOf(drawing, surface);
	const { color, width } = drawing.style;
	let last = first;
	const shape = (): MarkShape => {
		const from = place.units(first);
		const to = place.units(last);
		return { kind, color, width, geom: { x1: from.x, y1: from.y, x2: to.x, y2: to.y }, text: null };
	};
	const isSlip = () => distance(first, last) < MIN_SHAPE_PX;
	return {
		take(at: Point) {
			last = at;
		},
		show() {
			drawing.marks.setLive({
				page: surface.page,
				shape: isSlip() ? null : shape(),
				hides: NOTHING,
			});
		},
		end() {
			if (isSlip()) return;
			drawing.marks.add(surface.page, shape());
			drawing.reveal();
		},
		cancel() {},
	};
}

/** Opens a kept note to rewrite. */
export function editNote(drawing: PageDrawing, note: Extract<PageMark, { kind: "text" }>) {
	drawing.marks.openNote({
		page: note.page,
		markId: note.id,
		geom: note.geom,
		text: note.text,
		style: { color: note.color, width: note.width },
	});
}

function textGesture(drawing: PageDrawing, surface: DrawSurface, first: Point) {
	const place = placeOf(drawing, surface);
	return {
		take() {},
		show() {},
		end() {
			const hit = markAt(place.marks(), place.px(first), place.view);
			if (hit?.kind === "text") return editNote(drawing, hit);
			const at = place.units(first);
			const { color, width } = drawing.style;
			drawing.marks.openNote({
				page: surface.page,
				markId: null,
				geom: { x: at.x, y: at.y, w: NOTE_WIDTH },
				text: "",
				style: { color, width },
			});
			drawing.reveal();
		},
		cancel() {},
	};
}

function eraserGesture(drawing: PageDrawing, surface: DrawSurface, first: Point) {
	const place = placeOf(drawing, surface);
	const erased = new Map<string, PageMark>();
	let last: Point | null = null;
	const eraseAt = (at: Point) => {
		const left = place.marks().filter((mark) => !erased.has(mark.id));
		for (const mark of marksAt(left, place.px(at), place.view)) erased.set(mark.id, mark);
	};
	// A quick drag reports points far apart: the marks between them are rubbed out too.
	const take = (at: Point) => {
		const from = last ?? at;
		const steps = Math.max(1, Math.ceil(distance(from, at) / HIT_PX));
		for (let i = 1; i <= steps; i++)
			eraseAt({
				x: from.x + ((at.x - from.x) * i) / steps,
				y: from.y + ((at.y - from.y) * i) / steps,
			});
		last = at;
	};
	take(first);
	return {
		take,
		show() {
			drawing.marks.setLive({ page: surface.page, shape: null, hides: new Set(erased.keys()) });
		},
		end() {
			drawing.marks.remove([...erased.values()]);
		},
		cancel() {},
	};
}

function selectGesture(drawing: PageDrawing, surface: DrawSurface, first: Point) {
	const place = placeOf(drawing, surface);
	const hit = markAt(place.marks(), place.px(first), place.view);
	const wasPicked = hit !== null && drawing.marks.picked()?.id === hit.id;
	drawing.marks.pick(hit);
	let last = first;
	let isMoving = false;
	const moved = () => {
		const from = place.units(first, false);
		const to = place.units(last, false);
		return hit ? movedShape(hit, to.x - from.x, to.y - from.y) : null;
	};
	return {
		take(at: Point) {
			last = at;
			if (hit && distance(first, at) > TAP_SLOP_PX) isMoving = true;
		},
		show() {
			if (!hit || !isMoving) return;
			drawing.marks.setLive({ page: surface.page, shape: moved(), hides: new Set([hit.id]) });
		},
		end() {
			const shape = moved();
			if (!hit || !shape) return;
			if (isMoving) drawing.marks.change(hit, shape);
			else if (wasPicked && hit.kind === "text") editNote(drawing, hit);
		},
		cancel() {},
	};
}

const IDLE: ToolGesture = { take() {}, show() {}, end() {}, cancel() {} };

/**
 * The press of the picked tool that begins at client point `first` on `surface`. A press while
 * a note is written keeps the note first; with the text or select tool it does nothing else.
 */
export function beginGesture(
	drawing: PageDrawing,
	surface: DrawSurface,
	first: Point,
): ToolGesture {
	const { tool } = drawing.style;
	if (drawing.marks.note()) {
		drawing.marks.closeNote();
		if (tool === "text" || tool === "select") return IDLE;
	}
	switch (tool) {
		case "pen":
		case "highlighter":
			return strokeGesture(drawing, surface, tool, first);
		case "rect":
		case "ellipse":
		case "arrow":
			return boxGesture(drawing, surface, tool, first);
		case "text":
			return textGesture(drawing, surface, first);
		case "eraser":
			return eraserGesture(drawing, surface, first);
		case "select":
			return selectGesture(drawing, surface, first);
	}
}
