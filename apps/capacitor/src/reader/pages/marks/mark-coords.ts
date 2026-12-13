import type { PageRotation } from "@lesefluss/core";
import { MARK_UNITS } from "./mark-model";

type Point = { x: number; y: number };

/** A point in fractions of the page, turned clockwise with it. */
export function turnedPoint(x: number, y: number, rotation: PageRotation): Point {
	if (rotation === 90) return { x: 1 - y, y: x };
	if (rotation === 180) return { x: 1 - x, y: 1 - y };
	if (rotation === 270) return { x: y, y: 1 - x };
	return { x, y };
}

const backTurn = (rotation: PageRotation) => ((360 - rotation) % 360) as PageRotation;

/** The unturned page's units under a point shown at fractions `shown` of the turned page. */
export function unitsAt(shown: Point, rotation: PageRotation): Point {
	const kept = turnedPoint(shown.x, shown.y, backTurn(rotation));
	return { x: kept.x * MARK_UNITS, y: kept.y * MARK_UNITS };
}

/**
 * The SVG box a shown page's marks draw in: `MARK_UNITS` wide and as high as the
 * shown page's shape makes it, so strokes keep their width in every direction.
 */
export function marksBox(shownAspect: number, rotation: PageRotation) {
	const height = MARK_UNITS * shownAspect;
	const sideways = rotation === 90 || rotation === 270;
	return { width: MARK_UNITS, height, pageWidth: sideways ? height : MARK_UNITS };
}

/** An SVG path through unturned page units `pts`, as shown turned in a box `height` high. */
export function strokePath(pts: readonly number[], rotation: PageRotation, height: number): string {
	let d = "";
	for (let i = 0; i + 1 < pts.length; i += 2) {
		const at = turnedPoint(pts[i] / MARK_UNITS, pts[i + 1] / MARK_UNITS, rotation);
		const x = Math.round(at.x * MARK_UNITS * 10) / 10;
		const y = Math.round(at.y * height * 10) / 10;
		d += `${i === 0 ? "M" : "L"}${x} ${y}`;
	}
	// A dot: a path of one point draws nothing without a second.
	if (pts.length === 2) d += "l0.1 0";
	return d;
}
