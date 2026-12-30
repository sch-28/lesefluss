// @vitest-environment node
import { describe, expect, it } from "vitest";
import { fitPage } from "../layout/fit";
import { edgesOf, gestureToAction, type PressContext } from "../page-gestures";
import {
	atStart,
	FIT_ZOOM,
	isAtEdge,
	offsetOf,
	panBy,
	panOf,
	settleNearFit,
	stepZoom,
	tapStep,
	withPan,
	type ZoomFrame,
	zoomAt,
	zoomPercent,
} from "../page-zoom";
import { doubleTapZoom, pinchOf, pinchStep } from "../page-zoom-gestures";
import { isWheelStep, wheelZoom } from "../page-zoom-wheel";

const frame: ZoomFrame = { base: { width: 300, height: 400 }, box: { width: 300, height: 500 } };

describe("a page whose foot a bar covers (LESE-439)", () => {
	const box = { width: 300, height: 500 };
	const covered = (height: number, foot: number): ZoomFrame => ({
		base: { width: 300, height },
		box,
		foot,
	});

	it("stays where it is while it clears the bar, and moves up no further than it must", () => {
		expect(offsetOf(FIT_ZOOM, covered(400, 50))).toEqual({ x: 0, y: 50 });
		expect(offsetOf(FIT_ZOOM, covered(400, 80))).toEqual({ x: 0, y: 20 });
		expect(offsetOf(FIT_ZOOM, covered(480, 80))).toEqual({ x: 0, y: 0 });
	});

	it("pans until its foot is clear, zoomed or not", () => {
		const down = { x: 0, y: 9999 };
		for (const [height, zoom] of [
			[480, 1],
			[400, 2],
		]) {
			const at = panBy({ ...FIT_ZOOM, zoom }, covered(height, 80), down);
			expect(offsetOf(at, covered(height, 80)).y + height * zoom).toBe(box.height - 80);
			const spare = box.height - height * zoom;
			expect(offsetOf(at, covered(height, 0)).y, "back once the bar is gone").toBe(
				spare > 0 ? spare / 2 : spare,
			);
		}
	});
});

describe("page zoom", () => {
	it("a pinch zooms as the fingers spread, keeps the point between them under them, and pans as they move", () => {
		const strip: ZoomFrame = {
			base: { width: 400, height: 4000 },
			box: { width: 400, height: 800 },
		};
		const from = withPan(1, strip, { x: 0, y: 1000 });
		const was = pinchOf({ x: 150, y: 400 }, { x: 250, y: 400 });
		const spread = pinchOf({ x: 100, y: 400 }, { x: 300, y: 400 });
		const zoomed = pinchStep(from, strip, was, spread, spread.mid);
		expect(zoomed.zoom).toBe(2);
		expect(panOf(zoomed, strip)).toEqual({ x: 200, y: 2400 });
		const moved = pinchOf({ x: 100, y: 300 }, { x: 300, y: 300 });
		const panned = pinchStep(zoomed, strip, spread, moved, moved.mid);
		expect(panned.zoom).toBe(2);
		expect(panOf(panned, strip)).toEqual({ x: 200, y: 2500 });
	});

	it("Ctrl + wheel zooms in on a wheel up and out on a wheel down, at the pointer, within 50 % and 500 %", () => {
		const at = { x: 150, y: 250 };
		const px = (deltaY: number) => ({ deltaY, deltaMode: 0 });
		const zoomedIn = wheelZoom(FIT_ZOOM, frame, px(-10), at);
		expect(zoomedIn.zoom).toBeCloseTo(Math.exp(0.05));
		expect(wheelZoom(zoomedIn, frame, px(10), at).zoom).toBe(1);
		expect(wheelZoom({ ...FIT_ZOOM, zoom: 0.52 }, frame, px(400), at).zoom).toBe(0.5);
		expect(wheelZoom({ ...FIT_ZOOM, zoom: 4.9 }, frame, px(-2000), at).zoom).toBe(5);
	});

	it("a slow trackpad pinch leaves fit, its small steps never pulled back onto it", () => {
		const at = { x: 150, y: 250 };
		let state = FIT_ZOOM;
		for (let i = 0; i < 5; i++) state = wheelZoom(state, frame, { deltaY: -0.8, deltaMode: 0 }, at);
		expect(state.zoom).toBeCloseTo(Math.exp(0.02), 6);
		state = FIT_ZOOM;
		for (let i = 0; i < 5; i++) state = wheelZoom(state, frame, { deltaY: 0.8, deltaMode: 0 }, at);
		expect(state.zoom).toBeCloseTo(Math.exp(-0.02), 6);
	});

	it("a mouse wheel notch zooms by 10 %, in pixels or lines, and stops once on fit", () => {
		const at = { x: 150, y: 250 };
		const notch = { deltaY: -100, deltaMode: 0 };
		expect(isWheelStep(notch)).toBe(true);
		expect(isWheelStep({ deltaY: -4, deltaMode: 0 })).toBe(false);
		expect(isWheelStep({ deltaY: -3, deltaMode: 1 })).toBe(true);
		expect(wheelZoom(FIT_ZOOM, frame, notch, at).zoom).toBeCloseTo(1.1);
		expect(wheelZoom(FIT_ZOOM, frame, { deltaY: 3, deltaMode: 1 }, at).zoom).toBeCloseTo(1 / 1.1);
		let state = FIT_ZOOM;
		for (let i = 0; i < 8; i++) state = wheelZoom(state, frame, notch, at);
		expect(state.zoom, "several notches to double").toBeCloseTo(1.1 ** 8);
		expect(
			wheelZoom({ ...FIT_ZOOM, zoom: 1.05 }, frame, { deltaY: 100, deltaMode: 0 }, at).zoom,
		).toBe(1);
		expect(wheelZoom({ ...FIT_ZOOM, zoom: 0.95 }, frame, notch, at).zoom).toBe(1);
	});

	it("goes below fit, centred in the view, and only zooms in near fit settle back to it", () => {
		const small = zoomAt(FIT_ZOOM, frame, 0.5);
		expect(small.zoom).toBe(0.5);
		expect(offsetOf(small, frame)).toEqual({ x: 75, y: 150 });
		expect(zoomAt(FIT_ZOOM, frame, 0.1).zoom).toBe(0.5);
		expect(settleNearFit(small, frame)).toBe(small);
		expect(settleNearFit({ ...FIT_ZOOM, zoom: 0.95 }, frame).zoom).toBe(0.95);
		expect(settleNearFit({ ...FIT_ZOOM, zoom: 1.1 }, frame).zoom).toBe(1);
		expect(doubleTapZoom(small, frame, { x: 150, y: 250 }).zoom).toBe(1);
	});

	it("two fingers zoom no further out than fit, as before, but zoom in from below it", () => {
		const was = pinchOf({ x: 100, y: 250 }, { x: 200, y: 250 });
		const closer = pinchOf({ x: 125, y: 250 }, { x: 175, y: 250 });
		expect(pinchStep(FIT_ZOOM, frame, was, closer, closer.mid).zoom).toBe(1);
		const below = { ...FIT_ZOOM, zoom: 0.6 };
		expect(pinchStep(below, frame, was, closer, closer.mid).zoom).toBe(0.6);
		expect(pinchStep(below, frame, closer, was, was.mid).zoom).toBeCloseTo(1.2);
	});

	it("steps on the 25 % grid between 50 % and 500 %", () => {
		expect(stepZoom(1, 1)).toBe(1.25);
		expect(stepZoom(1.1, 1)).toBe(1.25);
		expect(stepZoom(1, -1)).toBe(0.75);
		expect(stepZoom(0.5, -1)).toBe(0.5);
		expect(stepZoom(5, 1)).toBe(5);
		expect(zoomPercent(1.25)).toBe("125%");
	});

	it("centres a page smaller than the view and pans nowhere", () => {
		expect(panOf(FIT_ZOOM, frame)).toEqual({ x: 0, y: 0 });
		expect(offsetOf(FIT_ZOOM, frame)).toEqual({ x: 0, y: 50 });
		expect(isAtEdge(FIT_ZOOM, frame, 1, "ltr")).toBe(true);
		expect(tapStep(FIT_ZOOM, frame, 1, "ltr")).toBeNull();
	});

	it("keeps the point under the finger where it is while zooming", () => {
		const focal = { x: 100, y: 250 };
		const zoomed = zoomAt(FIT_ZOOM, frame, 2, focal);
		const off = offsetOf(zoomed, frame);
		// page point (100, 200) at zoom 1 sits at (200, 400) of the zoomed page
		expect(off.x + 200).toBeCloseTo(focal.x);
		expect(off.y + 400).toBeCloseTo(focal.y);
		expect(zoomAt(zoomed, frame, 1).zoom).toBe(1);
	});

	it("double tap goes to 200 % and any zoom back to 100 %", () => {
		const zoomed = doubleTapZoom(FIT_ZOOM, frame, { x: 150, y: 250 });
		expect(zoomed.zoom).toBe(2);
		expect(doubleTapZoom({ ...zoomed, zoom: 3.5 }, frame, { x: 0, y: 0 }).zoom).toBe(1);
	});

	it("pans within the page and never past its edges", () => {
		const zoomed = atStart({ zoom: 2, centre: { x: 0.5, y: 0.5 } }, "ltr");
		expect(panOf(zoomed, frame)).toEqual({ x: 0, y: 0 });
		const far = panBy(zoomed, frame, { x: 10_000, y: 10_000 });
		expect(panOf(far, frame)).toEqual({ x: 300, y: 300 });
		expect(panOf(atStart(far, "rtl"), frame)).toEqual({ x: 300, y: 0 });
	});

	it("keeps the place in view across a resize, since the centre is a fraction", () => {
		const zoomed = { zoom: 2, centre: { x: 0.25, y: 0.5 } };
		const wide: ZoomFrame = {
			base: { width: 600, height: 800 },
			box: { width: 600, height: 1000 },
		};
		const at = (f: ZoomFrame) => {
			const pan = panOf(zoomed, f);
			return (pan.x + f.box.width / 2) / (f.base.width * 2);
		};
		expect(at(frame)).toBeCloseTo(at(wide));
	});

	it("a forward tap pans down the column, then to the next column's top, then turns", () => {
		let state = atStart({ zoom: 2, centre: { x: 0, y: 0 } }, "ltr");
		const seen: Array<{ x: number; y: number }> = [];
		for (let i = 0; i < 10; i++) {
			const next = tapStep(state, frame, 1, "ltr");
			if (!next) break;
			state = next;
			seen.push(panOf(state, frame));
		}
		expect(seen).toEqual([
			{ x: 0, y: 300 },
			{ x: 270, y: 0 },
			{ x: 270, y: 300 },
			{ x: 300, y: 0 },
			{ x: 300, y: 300 },
		]);
		expect(tapStep(state, frame, 1, "ltr")).toBeNull();
		expect(panOf(tapStep(state, frame, -1, "ltr") ?? FIT_ZOOM, frame)).toEqual({ x: 300, y: 0 });
	});

	it("fit width fills the view's width up to the desktop cap", () => {
		const letter = { width: 612, height: 792 };
		expect(fitPage(letter, { width: 390, height: 300 }, "width").width).toBeCloseTo(390);
		expect(fitPage(letter, { width: 390, height: 300 }, "page").height).toBeCloseTo(300);
		expect(fitPage(letter, { width: 2560, height: 5000 }, "width").width).toBeCloseTo(1000);
	});

	it("fit height fills the view's height, wider than the view if it must, and original keeps the page's size", () => {
		const landscape = { width: 792, height: 612 };
		const tall = fitPage(landscape, { width: 390, height: 700 }, "height");
		expect(tall.height).toBeCloseTo(700);
		expect(tall.width).toBeGreaterThan(390);
		expect(fitPage(landscape, { width: 390, height: 700 }, "original")).toEqual({
			width: 792,
			height: 612,
			scale: 1,
		});
	});
});

const press = (over: Partial<PressContext> = {}): PressContext => ({
	zoom: FIT_ZOOM,
	frame,
	direction: "ltr",
	stoppedFling: false,
	edges: edgesOf(FIT_ZOOM, frame, "ltr"),
	...over,
});

describe("what a press does to a page", () => {
	const zoomed = atStart({ zoom: 2, centre: { x: 0, y: 0 } }, "ltr");

	it("turns at fit on a side tap or a swipe, and toggles the bars in the middle", () => {
		expect(gestureToAction({ kind: "tap", zone: 1 }, press())).toEqual({ kind: "turn", by: 1 });
		expect(gestureToAction({ kind: "tap", zone: -1 }, press())).toEqual({ kind: "turn", by: -1 });
		expect(gestureToAction({ kind: "swipe", direction: 1 }, press())).toEqual({
			kind: "turn",
			by: 1,
		});
		expect(gestureToAction({ kind: "tap", zone: 0 }, press())).toEqual({ kind: "bars" });
		expect(gestureToAction(null, press())).toEqual({ kind: "none" });
	});

	it("pans a zoomed page on a forward tap before it turns", () => {
		const action = gestureToAction(
			{ kind: "tap", zone: 1 },
			press({ zoom: zoomed, edges: edgesOf(zoomed, frame, "ltr") }),
		);
		expect(action.kind).toBe("move");
	});

	it("a swipe on a zoomed page turns only from the edge it was already at", () => {
		const mid = { zoom: 2, centre: { x: 0.5, y: 0.5 } };
		expect(
			gestureToAction(
				{ kind: "swipe", direction: 1 },
				press({ zoom: mid, edges: edgesOf(mid, frame, "ltr") }),
			),
		).toEqual({ kind: "none" });
		expect(
			gestureToAction(
				{ kind: "swipe", direction: -1 },
				press({ zoom: zoomed, edges: edgesOf(zoomed, frame, "ltr") }),
			),
		).toEqual({ kind: "turn", by: -1 });
	});

	it("a tap that stopped a fling does nothing", () => {
		expect(gestureToAction({ kind: "tap", zone: 1 }, press({ stoppedFling: true }))).toEqual({
			kind: "none",
		});
	});

	it("follows the tap-zone preset on a side tap, but a swipe keeps its way", () => {
		const swapped = press({ tapZones: "swapped" });
		expect(gestureToAction({ kind: "tap", zone: -1 }, swapped)).toEqual({ kind: "turn", by: 1 });
		expect(gestureToAction({ kind: "tap", zone: 1 }, swapped)).toEqual({ kind: "turn", by: -1 });
		expect(gestureToAction({ kind: "swipe", direction: -1 }, swapped)).toEqual({
			kind: "turn",
			by: -1,
		});
		expect(gestureToAction({ kind: "tap", zone: -1 }, press({ tapZones: "forward" }))).toEqual({
			kind: "turn",
			by: 1,
		});
		expect(gestureToAction({ kind: "tap", zone: 0 }, swapped)).toEqual({ kind: "bars" });
	});

	it("reads the sides the other way round for right-to-left", () => {
		expect(gestureToAction({ kind: "tap", zone: -1 }, press({ direction: "rtl" }))).toEqual({
			kind: "turn",
			by: 1,
		});
		expect(gestureToAction({ kind: "swipe", direction: -1 }, press({ direction: "rtl" }))).toEqual({
			kind: "turn",
			by: 1,
		});
		expect(gestureToAction({ kind: "tap", zone: 1 }, press({ direction: "rtl" }))).toEqual({
			kind: "turn",
			by: -1,
		});
		expect(gestureToAction({ kind: "tap", zone: 0 }, press({ direction: "rtl" }))).toEqual(
			gestureToAction({ kind: "tap", zone: 0 }, press({})),
		);
	});
});
