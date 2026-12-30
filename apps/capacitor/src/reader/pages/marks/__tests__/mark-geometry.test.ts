import { describe, expect, it } from "vitest";
import { marksBox, strokePath, turnedPoint, unitsAt } from "../mark-coords";
import { MARK_UNITS, MAX_STROKE_POINTS } from "../mark-model";
import { simplifyStroke } from "../simplify";

describe("marks on a turned page", () => {
	it.each([0, 90, 180, 270] as const)("finds the same page spot back at %i degrees", (rotation) => {
		const kept = { x: 0.2, y: 0.7 };
		const shown = turnedPoint(kept.x, kept.y, rotation);
		const units = unitsAt(shown, rotation);
		expect(units.x).toBeCloseTo(kept.x * MARK_UNITS);
		expect(units.y).toBeCloseTo(kept.y * MARK_UNITS);
	});

	it("turns the top left corner to the top right at 90 degrees", () => {
		expect(turnedPoint(0, 0, 90)).toEqual({ x: 1, y: 0 });
	});

	it("draws a stroke where it was made, in a box as tall as the shown page", () => {
		const box = marksBox(1.5, 0);
		expect(box).toEqual({ width: MARK_UNITS, height: 15000, pageWidth: MARK_UNITS });
		expect(strokePath([0, 0, 10000, 10000], 0, box.height)).toBe("M0 0L10000 15000");
		expect(strokePath([5000, 5000], 0, box.height)).toBe("M5000 7500l0.1 0");
	});

	it("measures a stroke's width by the unturned page's width on a turned one", () => {
		expect(marksBox(0.5, 90).pageWidth).toBe(5000);
	});
});

describe("a finished stroke", () => {
	it("keeps the ends, drops points on a straight line and clamps to the page", () => {
		const line = Array.from({ length: 50 }, (_, i) => ({ x: i * 10, y: i * 10 }));
		expect(simplifyStroke([...line, { x: 12000, y: -5 }])).toEqual([0, 0, 490, 490, 10000, 0]);
	});

	it("fits a long wiggly stroke under the point limit", () => {
		const wiggle = Array.from({ length: MAX_STROKE_POINTS * 4 }, (_, i) => ({
			x: i,
			y: 5000 + (i % 2 === 0 ? 300 : -300),
		}));
		const pts = simplifyStroke(wiggle);
		expect(pts.length / 2).toBeLessThanOrEqual(MAX_STROKE_POINTS);
		expect(pts.every((value) => Number.isInteger(value) && value >= 0 && value <= MARK_UNITS)).toBe(
			true,
		);
	});
});
