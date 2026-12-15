import { describe, expect, it, vi } from "vitest";
import { drawArbiter } from "../draw-arbiter";
import { stripDrawPointers } from "../strip-draw-pointers";

function stripOf() {
	const sink = { begin: vi.fn(() => true), extend: vi.fn(), end: vi.fn(), cancel: vi.fn() };
	const strip = document.createElement("div");
	strip.setPointerCapture = vi.fn();
	let top = 1000;
	Object.defineProperty(strip, "scrollTop", {
		get: () => top,
		set: (to: number) => {
			top = to;
		},
	});
	document.body.append(strip);
	return { sink, strip, pointers: stripDrawPointers(drawArbiter(sink)) };
}

const event = (strip: HTMLElement, id: number, type: string, y: number, button = 0, time = 0) =>
	({
		pointerId: id,
		pointerType: type,
		button,
		width: 10,
		height: 10,
		timeStamp: time,
		clientX: 100,
		clientY: y,
		target: strip,
		currentTarget: strip,
		preventDefault: vi.fn(),
	}) as never;

describe("the strip's pointers while drawing (LESE-413.8 ac-4)", () => {
	it("one finger draws and scrolls nothing", () => {
		const { sink, strip, pointers } = stripOf();
		pointers.onPointerDown(event(strip, 1, "touch", 300));
		pointers.onPointerMove(event(strip, 1, "touch", 100, 0, 10));
		pointers.onPointerUp(event(strip, 1, "touch", 100, 0, 20));
		expect(sink.end).toHaveBeenCalledOnce();
		expect(strip.scrollTop).toBe(1000);
	});

	it("two fingers drop the stroke and scroll the strip by their mean move", () => {
		const { sink, strip, pointers } = stripOf();
		pointers.onPointerDown(event(strip, 1, "touch", 300));
		pointers.onPointerDown(event(strip, 2, "touch", 300, 0, 50));
		expect(sink.cancel).toHaveBeenCalledOnce();
		pointers.onPointerMove(event(strip, 1, "touch", 200, 0, 60));
		pointers.onPointerMove(event(strip, 2, "touch", 200, 0, 70));
		expect(strip.scrollTop, "both fingers 100 px up scroll 100 px on").toBe(1100);
		pointers.onPointerUp(event(strip, 1, "touch", 200, 0, 80));
		pointers.onPointerUp(event(strip, 2, "touch", 200, 0, 90));
		pointers.onPointerMove(event(strip, 2, "touch", 0, 0, 100));
		expect(strip.scrollTop, "lifted fingers scroll nothing").toBe(1100);
	});

	it("a mouse's middle button drags the strip; its main button draws", () => {
		const { sink, strip, pointers } = stripOf();
		const middle = event(strip, 1, "mouse", 300, 1) as { preventDefault: () => void };
		pointers.onPointerDown(middle as never);
		expect(middle.preventDefault, "no autoscroll on top of the drag").toHaveBeenCalledOnce();
		pointers.onPointerMove(event(strip, 1, "mouse", 500, 1));
		expect(strip.scrollTop).toBe(800);
		pointers.onPointerUp(event(strip, 1, "mouse", 500, 1));
		expect(sink.begin).not.toHaveBeenCalled();
		pointers.onPointerDown(event(strip, 1, "mouse", 300));
		expect(sink.begin).toHaveBeenCalledOnce();
	});
});
