import type { PageRotation } from "@lesefluss/core";
import { turnedPoint } from "./mark-coords";
import { MARK_UNITS, type MarkShape, type PageMark, strokeWidthOf } from "./mark-model";
import { unitPoints } from "./mark-shapes";

type Point = { x: number; y: number };
type Box = { left: number; top: number; right: number; bottom: number };

/** How near a press must come to a mark's line to take it, past half the line's width. */
export const HIT_PX = 8;
const ELLIPSE_STEPS = 48;

/** A page as shown, in px: its size, its turn and where its notes' boxes lie on it. */
export type HitView = {
	width: number;
	height: number;
	rotation: PageRotation;
	noteBox(id: string): Box | null;
};

function distanceToSegment(p: Point, a: Point, b: Point): number {
	const dx = b.x - a.x;
	const dy = b.y - a.y;
	const length = dx * dx + dy * dy;
	if (length === 0) return Math.hypot(p.x - a.x, p.y - a.y);
	const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length));
	return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function distanceToLine(p: Point, points: readonly Point[], isClosed: boolean): number {
	if (points.length === 1) return Math.hypot(p.x - points[0].x, p.y - points[0].y);
	let nearest = Number.POSITIVE_INFINITY;
	const last = isClosed ? points.length : points.length - 1;
	for (let i = 0; i < last; i++)
		nearest = Math.min(nearest, distanceToSegment(p, points[i], points[(i + 1) % points.length]));
	return nearest;
}

/** The outline a press is measured against, in px of the shown page. */
function outlineOf(mark: MarkShape, view: HitView): { points: Point[]; isClosed: boolean } {
	const shown = unitPoints(mark).map((point) => {
		const at = turnedPoint(point.x / MARK_UNITS, point.y / MARK_UNITS, view.rotation);
		return { x: at.x * view.width, y: at.y * view.height };
	});
	if (mark.kind === "rect") {
		const [a, b] = shown;
		return {
			points: [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }],
			isClosed: true,
		};
	}
	if (mark.kind === "ellipse") {
		const [a, b] = shown;
		const cx = (a.x + b.x) / 2;
		const cy = (a.y + b.y) / 2;
		const rx = Math.abs(b.x - a.x) / 2;
		const ry = Math.abs(b.y - a.y) / 2;
		const points = Array.from({ length: ELLIPSE_STEPS }, (_, i) => {
			const angle = (i / ELLIPSE_STEPS) * Math.PI * 2;
			return { x: cx + rx * Math.cos(angle), y: cy + ry * Math.sin(angle) };
		});
		return { points, isClosed: true };
	}
	return { points: shown, isClosed: false };
}

function isNear(mark: PageMark, at: Point, view: HitView): boolean {
	if (mark.kind === "text") {
		const box = view.noteBox(mark.id);
		if (!box) return false;
		return (
			at.x >= box.left - HIT_PX &&
			at.x <= box.right + HIT_PX &&
			at.y >= box.top - HIT_PX &&
			at.y <= box.bottom + HIT_PX
		);
	}
	const sideways = view.rotation === 90 || view.rotation === 270;
	const pageWidthPx = sideways ? view.height : view.width;
	const halfLine = (strokeWidthOf(mark.kind, mark.width) / MARK_UNITS) * (pageWidthPx / 2);
	const { points, isClosed } = outlineOf(mark, view);
	return distanceToLine(at, points, isClosed) <= HIT_PX + halfLine;
}

/**
 * The topmost mark a press at `at` (px from the shown page's top left) touches: notes lie over
 * the drawn marks, and a later mark over an earlier one. A shape is taken by its line, not inside.
 */
export function markAt(marks: readonly PageMark[], at: Point, view: HitView): PageMark | null {
	for (const kind of ["notes", "drawn"] as const)
		for (let i = marks.length - 1; i >= 0; i--) {
			const mark = marks[i];
			if ((mark.kind === "text") !== (kind === "notes")) continue;
			if (isNear(mark, at, view)) return mark;
		}
	return null;
}

/** Every mark a press at `at` touches, as the eraser takes them. */
export function marksAt(marks: readonly PageMark[], at: Point, view: HitView): PageMark[] {
	return marks.filter((mark) => isNear(mark, at, view));
}
