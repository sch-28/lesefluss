import { MARK_UNITS, MAX_STROKE_POINTS } from "./mark-model";

type Point = { x: number; y: number };

const BASE_TOLERANCE = 2;

function distanceToSegment(p: Point, a: Point, b: Point): number {
	const dx = b.x - a.x;
	const dy = b.y - a.y;
	const length = dx * dx + dy * dy;
	if (length === 0) return Math.hypot(p.x - a.x, p.y - a.y);
	const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length));
	return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** Ramer-Douglas-Peucker, iterative so a long stroke cannot overflow the stack. */
function rdp(points: readonly Point[], tolerance: number): Point[] {
	if (points.length < 3) return [...points];
	const keep = new Uint8Array(points.length);
	keep[0] = 1;
	keep[points.length - 1] = 1;
	const spans: [number, number][] = [[0, points.length - 1]];
	while (spans.length > 0) {
		const [from, to] = spans.pop() as [number, number];
		let farthest = -1;
		let distance = tolerance;
		for (let i = from + 1; i < to; i++) {
			const d = distanceToSegment(points[i], points[from], points[to]);
			if (d > distance) {
				distance = d;
				farthest = i;
			}
		}
		if (farthest < 0) continue;
		keep[farthest] = 1;
		spans.push([from, farthest], [farthest, to]);
	}
	return points.filter((_, i) => keep[i] === 1);
}

const toUnit = (n: number) => Math.min(MARK_UNITS, Math.max(0, Math.round(n)));

function quantised(points: readonly Point[]): number[] {
	const pts: number[] = [];
	for (const point of points) {
		const x = toUnit(point.x);
		const y = toUnit(point.y);
		const n = pts.length;
		if (n >= 2 && pts[n - 2] === x && pts[n - 1] === y) continue;
		pts.push(x, y);
	}
	return pts;
}

/** Every so many points, the ends kept: a scribble no tolerance thins enough costs one pass. */
function evenly(pts: number[], most: number): number[] {
	const count = pts.length / 2;
	if (count <= most) return pts;
	const kept: number[] = [];
	for (let k = 0; k < most; k++) {
		const i = Math.round((k * (count - 1)) / (most - 1));
		kept.push(pts[2 * i], pts[2 * i + 1]);
	}
	return kept;
}

/** A stroke's points in page units, simplified and rounded to whole units, at most `MAX_STROKE_POINTS`. */
export function simplifyStroke(points: readonly Point[]): number[] {
	return evenly(quantised(rdp(points, BASE_TOLERANCE)), MAX_STROKE_POINTS);
}
