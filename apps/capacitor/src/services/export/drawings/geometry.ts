import type { PageMarkColor } from "@/services/db/schema";
import {
	MARK_COLORS,
	MARK_UNITS,
	type MarkShape,
	strokeWidthOf,
} from "@/services/page-marks/mark-model";

export type Matrix = readonly [number, number, number, number, number, number];

/** A page's visible box (CropBox within MediaBox) in PDF user space, and its /Rotate. */
export type PageBox = {
	x0: number;
	y0: number;
	x1: number;
	y1: number;
	rotate: 0 | 90 | 180 | 270;
};

/** The page as the reader shows it unturned: its size and the matrix from that y-down space into PDF user space. */
export type DisplaySpace = { width: number; height: number; matrix: Matrix };

/** pdf.js's viewport at scale 1, which the marks' units are fractions of. */
export function displaySpaceOf({ x0, y0, x1, y1, rotate }: PageBox): DisplaySpace {
	const w = x1 - x0;
	const h = y1 - y0;
	switch (rotate) {
		case 90:
			return { width: h, height: w, matrix: [0, 1, 1, 0, x0, y0] };
		case 180:
			return { width: w, height: h, matrix: [-1, 0, 0, 1, x1, y0] };
		case 270:
			return { width: h, height: w, matrix: [0, -1, -1, 0, x1, y1] };
		default:
			return { width: w, height: h, matrix: [1, 0, 0, -1, x0, y1] };
	}
}

/** As pdf.js reads /Rotate: a value that is not a quarter turn counts as none. */
export const normalizedRotation = (degrees: number): PageBox["rotate"] => {
	if (degrees % 90 !== 0) return 0;
	const turned = ((degrees % 360) + 360) % 360;
	return turned as PageBox["rotate"];
};

export const applyMatrix = ([a, b, c, d, e, f]: Matrix, x: number, y: number) => ({
	x: a * x + c * y + e,
	y: b * x + d * y + f,
});

export type PathCommand =
	| { op: "M" | "L"; x: number; y: number }
	| { op: "C"; x1: number; y1: number; x2: number; y2: number; x: number; y: number }
	| { op: "Z" };

export type Rgb = { r: number; g: number; b: number };

/** A drawn (non-note) mark in display space: its path and how it is stroked. */
export type StrokedMark = {
	path: PathCommand[];
	color: Rgb;
	lineWidth: number;
	isMarker: boolean;
};

export function rgbOf(hex: string): Rgb {
	const value = Number.parseInt(hex.slice(1), 16);
	return { r: ((value >> 16) & 255) / 255, g: ((value >> 8) & 255) / 255, b: (value & 255) / 255 };
}

export const markRgb = (color: PageMarkColor) => rgbOf(MARK_COLORS[color]);

/** The tint a note's paper has on screen: `color-mix(in srgb, color 22%, white)`. */
export function notePaperRgb(color: PageMarkColor): Rgb {
	const { r, g, b } = markRgb(color);
	const mix = (channel: number) => channel * 0.22 + 0.78;
	return { r: mix(r), g: mix(g), b: mix(b) };
}

const ARROW_HEAD_ANGLE = Math.PI / 7;
const ARROW_HEAD_PER_WIDTH = 6;
// Control point distance for a quarter ellipse drawn with one cubic Bézier.
const KAPPA = 0.5522847498;

/** A stroke, shape or arrow as the reader draws it, in a `width` × `height` y-down space; null for a note. */
export function strokedMark(shape: MarkShape, width: number, height: number): StrokedMark | null {
	if (shape.kind === "text") return null;
	const at = (x: number, y: number) => ({
		x: (x / MARK_UNITS) * width,
		y: (y / MARK_UNITS) * height,
	});
	const lineWidth = (strokeWidthOf(shape.kind, shape.width) * width) / MARK_UNITS;
	const look = { color: markRgb(shape.color), lineWidth, isMarker: shape.kind === "highlighter" };
	const path: PathCommand[] = [];
	switch (shape.kind) {
		case "pen":
		case "highlighter": {
			const { pts } = shape.geom;
			for (let i = 0; i + 1 < pts.length; i += 2) {
				path.push({ op: i === 0 ? "M" : "L", ...at(pts[i], pts[i + 1]) });
			}
			// A dot: one point strokes nothing without a second.
			if (pts.length === 2) {
				const only = at(pts[0], pts[1]);
				path.push({ op: "L", x: only.x + 0.01, y: only.y });
			}
			break;
		}
		case "rect": {
			const { x1, y1, x2, y2 } = shape.geom;
			path.push(
				{ op: "M", ...at(x1, y1) },
				{ op: "L", ...at(x2, y1) },
				{ op: "L", ...at(x2, y2) },
				{ op: "L", ...at(x1, y2) },
				{ op: "Z" },
			);
			break;
		}
		case "ellipse": {
			const from = at(shape.geom.x1, shape.geom.y1);
			const to = at(shape.geom.x2, shape.geom.y2);
			path.push(
				...ellipsePath(
					(from.x + to.x) / 2,
					(from.y + to.y) / 2,
					Math.abs(to.x - from.x) / 2,
					Math.abs(to.y - from.y) / 2,
				),
			);
			break;
		}
		case "arrow": {
			const from = at(shape.geom.x1, shape.geom.y1);
			const to = at(shape.geom.x2, shape.geom.y2);
			const length = Math.hypot(to.x - from.x, to.y - from.y);
			const head = Math.min(lineWidth * ARROW_HEAD_PER_WIDTH, length / 2);
			const angle = Math.atan2(to.y - from.y, to.x - from.x);
			const wing = (side: number) => {
				const a = angle + Math.PI + side * ARROW_HEAD_ANGLE;
				return { x: to.x + head * Math.cos(a), y: to.y + head * Math.sin(a) };
			};
			path.push(
				{ op: "M", ...from },
				{ op: "L", ...to },
				{ op: "M", ...wing(-1) },
				{ op: "L", ...to },
				{ op: "L", ...wing(1) },
			);
			break;
		}
	}
	return { path, ...look };
}

function ellipsePath(cx: number, cy: number, rx: number, ry: number): PathCommand[] {
	const kx = rx * KAPPA;
	const ky = ry * KAPPA;
	return [
		{ op: "M", x: cx + rx, y: cy },
		{ op: "C", x1: cx + rx, y1: cy + ky, x2: cx + kx, y2: cy + ry, x: cx, y: cy + ry },
		{ op: "C", x1: cx - kx, y1: cy + ry, x2: cx - rx, y2: cy + ky, x: cx - rx, y: cy },
		{ op: "C", x1: cx - rx, y1: cy - ky, x2: cx - kx, y2: cy - ry, x: cx, y: cy - ry },
		{ op: "C", x1: cx + kx, y1: cy - ry, x2: cx + rx, y2: cy - ky, x: cx + rx, y: cy },
		{ op: "Z" },
	];
}
