import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render } from "@/test/render";
import { withPan, type ZoomFrame } from "../page-zoom";
import { createPageZoom } from "../page-zoom-store";
import { type LaidZoom, SETTLE_MS, useLaidZoom, WHEEL_REST_MS } from "../use-laid-zoom";

const frame: ZoomFrame = { base: { width: 400, height: 3000 }, box: { width: 400, height: 800 } };

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

async function zoomedTo(zoom: number) {
	const store = createPageZoom();
	store.setFrame(frame);
	const view = { result: { current: undefined as unknown as LaidZoom } };
	function Probe() {
		view.result.current = useLaidZoom(store, { opensAtFit: false });
		return null;
	}
	await render(<Probe />);
	act(() => {
		view.result.current.hold();
		store.set(withPan(zoom, frame, { x: 9, y: 1200 }));
	});
	return { store, view };
}

it("a pinch lifted at 106 % glides to fit while still held, then lays out at fit (LESE-350)", async () => {
	const { store, view } = await zoomedTo(1.06);
	act(() => view.result.current.lift({ x: 150, y: 300 }));
	expect(view.result.current.isHeld).toBe(true);
	act(() => vi.advanceTimersByTime(SETTLE_MS + 50));
	expect(store.get().zoom).toBe(1);
	expect(view.result.current).toMatchObject({ level: 1, isHeld: false });
});

it("Ctrl + wheel resting at 110 % settles to fit too", async () => {
	const { store, view } = await zoomedTo(1);
	act(() => {
		view.result.current.holdForWheel({ x: 150, y: 300 });
		store.set(withPan(1.1, frame, { x: 9, y: 1200 }));
	});
	act(() => vi.advanceTimersByTime(WHEEL_REST_MS + SETTLE_MS + 50));
	expect(store.get().zoom).toBe(1);
	expect(view.result.current.isHeld).toBe(false);
});

it("a pinch lifted at 140 % keeps its zoom", async () => {
	const { store, view } = await zoomedTo(1.4);
	act(() => view.result.current.lift({ x: 150, y: 300 }));
	expect(view.result.current).toMatchObject({ level: 1.4, isHeld: false });
	expect(store.get().zoom).toBe(1.4);
});

it("a touch during the glide ends it at fit at once, not midway in the near-fit range", async () => {
	const { store, view } = await zoomedTo(1.1);
	act(() => view.result.current.lift({ x: 150, y: 300 }));
	act(() => {
		vi.advanceTimersByTime(SETTLE_MS / 3);
		view.result.current.hold();
	});
	expect(store.get().zoom).toBe(1);
	act(() => vi.advanceTimersByTime(SETTLE_MS * 2));
	expect(store.get().zoom).toBe(1);
	expect(view.result.current.isHeld).toBe(true);
});

it("a wheel pan without Ctrl that rests near fit keeps its zoom", async () => {
	const { store, view } = await zoomedTo(1.1);
	act(() => {
		view.result.current.holdForWheel();
		store.set(withPan(1.1, frame, { x: 20, y: 1300 }));
	});
	act(() => vi.advanceTimersByTime(WHEEL_REST_MS + SETTLE_MS + 50));
	expect(store.get().zoom).toBe(1.1);
	expect(view.result.current.isHeld).toBe(false);
});
