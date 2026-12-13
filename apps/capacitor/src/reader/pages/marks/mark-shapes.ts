import type { PageRotation } from "@lesefluss/core";
import { strokePath, turnedPoint } from "./mark-coords";
import { type BoxGeom, MARK_UNITS, type MarkShape } from "./mark-model";

type Point = { x: number; y: number };
/** A box in fractions of the page as shown. */
export type Bounds = { left: number; top: number; right: number; bottom: number };

const ARROW_HEAD_ANGLE = Math.PI / 7;
const ARROW_HEAD_PER_WIDTH = 6;

/** The unturned points that bound a mark: a stroke's points, a box's corners, a note's corner. */
export function unitPoints(shape: MarkShape): Point[] {
	const { geom } = shape;
	if ("pts" in geom) {
		const points: Point[] = [];
		for (let i = 0; i + 1 < geom.pts.length; i += 2)
			points.push({ x: geom.pts[i], y: geom.pts[i + 1] });
		return points;
	}
	if ("x1" in geom)
		return [
			{ x: geom.x1, y: geom.y1 },
			{ x: geom.x2, y: geom.y2 },
		];
	return [{ x: geom.x, y: geom.y }];
}

function boundsOf(points: readonly Point[]): Bounds {
	let left = Number.POSITIVE_INFINITY;
	let top = Number.POSITIVE_INFINITY;
	let right = Number.NEGATIVE_INFINITY;
	let bottom = Number.NEGATIVE_INFINITY;
	for (const point of points) {
		left = Math.min(left, point.x);
		top = Math.min(top, point.y);
		right = Math.max(right, point.x);
		bottom = Math.max(bottom, point.y);
	}
	return { left, top, right, bottom };
}

/** Where a mark lies on the page as shown, in fractions of it; a note's is only its corner. */
export function shownBounds(shape: MarkShape, rotation: PageRotation): Bounds {
	return boundsOf(
		unitPoints(shape).map((point) =>
			turnedPoint(point.x / MARK_UNITS, point.y / MARK_UNITS, rotation),
		),
	);
}

const clampShift = (shift: number, low: number, high: number) =>
	Math.round(Math.min(MARK_UNITS - high, Math.max(-low, shift)));

/** The mark moved by `dx`, `dy` unturned units, as far as the page lets it go. */
export function movedShape<T extends MarkShape>(shape: T, dx: number, dy: number): T {
	const kept = boundsOf(unitPoints(shape));
	const x = clampShift(dx, kept.left, kept.right);
	const y = clampShift(dy, kept.top, kept.bottom);
	const { geom } = shape;
	if ("pts" in geom)
		return { ...shape, geom: { pts: geom.pts.map((value, i) => value + (i % 2 === 0 ? x : y)) } };
	if ("x1" in geom)
		return {
			...shape,
			geom: { x1: geom.x1 + x, y1: geom.y1 + y, x2: geom.x2 + x, y2: geom.y2 + y },
		};
	return { ...shape, geom: { ...geom, x: geom.x + x, y: geom.y + y } };
}

/** A box's corners as shown, in the SVG's units: `height` is the shown page's. */
function shownCorners(geom: BoxGeom, rotation: PageRotation, height: number) {
	const at = (x: number, y: number) => {
		const turned = turnedPoint(x / MARK_UNITS, y / MARK_UNITS, rotation);
		return { x: turned.x * MARK_UNITS, y: turned.y * height };
	};
	return { from: at(geom.x1, geom.y1), to: at(geom.x2, geom.y2) };
}

/** A rectangle's outline as an SVG path, turned with its page. */
export function rectPath(geom: BoxGeom, rotation: PageRotation, height: number): string {
	const { x1, y1, x2, y2 } = geom;
	return `${strokePath([x1, y1, x2, y1, x2, y2, x1, y2], rotation, height)}Z`;
}

/** The circle drawn inside a box, turned with its page. */
export function ellipseOf(geom: BoxGeom, rotation: PageRotation, height: number) {
	const { from, to } = shownCorners(geom, rotation, height);
	return {
		cx: (from.x + to.x) / 2,
		cy: (from.y + to.y) / 2,
		rx: Math.abs(to.x - from.x) / 2,
		ry: Math.abs(to.y - from.y) / 2,
	};
}

/** An arrow's shaft and head as one SVG path, the head as long as six strokes are wide. */
export function arrowPath(
	geom: BoxGeom,
	rotation: PageRotation,
	height: number,
	strokeWidth: number,
): string {
	const { from, to } = shownCorners(geom, rotation, height);
	const length = Math.hypot(to.x - from.x, to.y - from.y);
	const head = Math.min(strokeWidth * ARROW_HEAD_PER_WIDTH, length / 2);
	const angle = Math.atan2(to.y - from.y, to.x - from.x);
	const wing = (side: number) => {
		const a = angle + Math.PI + side * ARROW_HEAD_ANGLE;
		return `${round(to.x + head * Math.cos(a))} ${round(to.y + head * Math.sin(a))}`;
	};
	const tip = `${round(to.x)} ${round(to.y)}`;
	return `M${round(from.x)} ${round(from.y)}L${tip}M${wing(-1)}L${tip}L${wing(1)}`;
}

const round = (value: number) => Math.round(value * 10) / 10;
