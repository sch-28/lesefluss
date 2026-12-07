import { describe, expect, it } from "vitest";
import {
	offsetOf,
	type PageZoom,
	type Point,
	settleNearFit,
	withPan,
	type ZoomFrame,
	zoomAt,
} from "../page-zoom";
import { doubleTapZoom, pinchOf, pinchStep } from "../page-zoom-gestures";
import { wheelZoom } from "../page-zoom-wheel";
import pinch from "./fixtures/device9-pinch-zooms.json";

const frame: ZoomFrame = { base: { width: 400, height: 3000 }, box: { width: 400, height: 800 } };

/** The page point (fit px) under `at` (box px). */
function pointUnder(state: PageZoom, at: Point, on = frame): Point {
	const offset = offsetOf(state, on);
	return { x: (at.x - offset.x) / state.zoom, y: (at.y - offset.y) / state.zoom };
}

describe("one anchor for every zoom (LESE-347)", () => {
	const zoomed = withPan(1.5, frame, { x: 100, y: 900 });
	// From fit: a double tap back to fit has no sideways room to keep the point in.
	const fit = withPan(1, frame, { x: 0, y: 900 });
	const focal = { x: 150, y: 300 };
	const centre = { x: 200, y: 400 };
	const was = pinchOf({ x: 100, y: 300 }, { x: 200, y: 300 });
	const spread = pinchOf({ x: 75, y: 300 }, { x: 225, y: 300 });
	const paths: [string, PageZoom, Point, (state: PageZoom) => PageZoom][] = [
		["pinch", zoomed, focal, (s) => pinchStep(s, frame, was, spread, focal)],
		[
			"Ctrl + wheel",
			zoomed,
			focal,
			(s) => wheelZoom(s, frame, { deltaY: -120, deltaMode: 0 }, focal),
		],
		["double tap", fit, focal, (s) => doubleTapZoom(s, frame, focal)],
		["bar or key", zoomed, centre, (s) => zoomAt(s, frame, 2)],
	];
	it.each(paths)("%s keeps the point under its focus where it was", (_, from, at, step) => {
		const before = pointUnder(from, at);
		const after = step(from);
		expect(after.zoom).not.toBe(from.zoom);
		const kept = pointUnder(after, at);
		expect(Math.abs(kept.x - before.x)).toBeLessThan(0.01);
		expect(Math.abs(kept.y - before.y)).toBeLessThan(0.01);
	});

	it("replays the zoom steps of the logged device 9 pinch (230 steps up to 4.6x and back to fit) through the anchor: a fixed point under the fingers drifts under half a pixel", () => {
		const strip: ZoomFrame = {
			base: { width: pinch.fitWidth, height: pinch.stripHeight },
			box: { width: pinch.fitWidth, height: 800 },
		};
		const fingersAt = { x: pinch.fitWidth / 2, y: 400 };
		let state = withPan(1, strip, { x: 0, y: pinch.scrollTop });
		const anchor = pointUnder(state, fingersAt, strip);
		let worst = 0;
		for (const zoom of pinch.zooms) {
			state = zoomAt(state, strip, zoom, fingersAt);
			const at = pointUnder(state, fingersAt, strip);
			worst = Math.max(worst, Math.hypot(at.x - anchor.x, at.y - anchor.y) * state.zoom);
		}
		expect(worst).toBeLessThan(0.5);
		expect(state.zoom).toBe(1);
		expect(Math.abs(offsetOf(state, strip).y + pinch.scrollTop)).toBeLessThan(0.5);
	});
});

describe("a pinch or Ctrl + wheel ending near fit lands on fit (LESE-350)", () => {
	const focal = { x: 150, y: 300 };
	// The zooms device 13's pinches out ended on (pinchout.d.json), then ones a reader means to keep.
	it.each([
		1.03, 1.05, 1.1, 1.06, 1.02,
	])("an end at %s settles to fit, the point under the fingers kept, no sideways room", (end) => {
		const state = withPan(end, frame, { x: 9, y: 1200 });
		const settled = settleNearFit(state, frame, focal);
		expect(settled.zoom).toBe(1);
		expect(offsetOf(settled, frame).x).toBe(0);
		const before = pointUnder(state, focal);
		const after = pointUnder(settled, focal);
		expect(Math.abs(after.y - before.y)).toBeLessThan(0.01);
	});

	it.each([1, 1.4, 2.04, 2.95])("an end at %s stays where it is", (end) => {
		const state = withPan(end, frame, { x: 20, y: 1200 });
		expect(settleNearFit(state, frame, focal)).toBe(state);
	});
});
