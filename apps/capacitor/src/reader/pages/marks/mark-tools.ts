import { TAP_SLOP_PX } from "../page-zones";
import type { DrawSurface } from "./draw-surface";
import { HIT_PX, markAt, marksAt } from "./mark-hit";
import {
	type BoxKind,
	type DrawTool,
	MAX_STROKE_POINTS,
	type MarkShape,
	type PageMark,
	type StrokeKind,
} from "./mark-model";
import { editNote, noteAt, placeOf } from "./mark-place";
import { movedShape } from "./mark-shapes";
import type { PageDrawing } from "./page-drawing";
import { simplifyStroke } from "./simplify";

type Point = { x: number; y: number };

/** One press of the picked tool, from its start to its end; `show` runs once a frame. */
export type ToolGesture = {
	take(at: Point): void;
	show(): void;
	end(): void;
	cancel(): void;
};

/** A stroke stops growing here; what it kept is simplified down to `MAX_STROKE_POINTS` as it ends. */
const MAX_RAW_POINTS = MAX_STROKE_POINTS * 4;
/** A shape dragged shorter than this is a slip, not a shape. */
const MIN_SHAPE_PX = 6;
const NOTHING: ReadonlySet<string> = new Set();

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

function textGesture(drawing: PageDrawing, surface: DrawSurface, first: Point) {
	return {
		take() {},
		show() {},
		end() {
			const note = noteAt(drawing, surface, first);
			drawing.marks.openNote(note);
			if (!note.markId) drawing.reveal();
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
 * `tool` differs from the picked one for a pen turned to its eraser end.
 */
export function beginGesture(
	drawing: PageDrawing,
	surface: DrawSurface,
	first: Point,
	tool: DrawTool = drawing.style.tool,
): ToolGesture {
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
