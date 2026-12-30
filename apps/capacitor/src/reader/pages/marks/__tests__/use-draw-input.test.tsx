import { useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../../../test/render";
import type { DrawArbiter } from "../draw-arbiter";
import { MARKS_SURFACE } from "../draw-surface";
import { createMarksStore } from "../marks-store";
import { type PageDrawing, PageDrawingContext } from "../page-drawing";
import { useDrawInput } from "../use-draw-input";

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
});

const PAGE = { left: 0, top: 0, right: 400, bottom: 600, width: 400, height: 600 } as DOMRect;

function Page({ onArbiter }: { onArbiter: (arbiter: DrawArbiter | null) => void }) {
	const root = useRef<HTMLDivElement>(null);
	onArbiter(useDrawInput(root));
	return (
		<div ref={root}>
			<div
				{...{ [MARKS_SURFACE]: 0 }}
				ref={(element) => {
					if (element) element.getBoundingClientRect = () => PAGE;
				}}
			/>
		</div>
	);
}

const marks = () =>
	createMarksStore("b", {
		load: async () => [],
		add: async () => {},
		update: async () => {},
		setDeleted: async () => {},
	});

function tap(arbiter: DrawArbiter | null, by = { type: "touch", button: 0 }) {
	const at = { id: 1, width: 10, height: 10, time: 0, x: 200, y: 300, ...by };
	arbiter?.down(at);
	arbiter?.up(at);
}

/** Whether a mouse press on the page would move the focus, as the browser then does. */
function mousedownMovesFocus(): boolean {
	const event = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
	document.body.querySelector(`[${MARKS_SURFACE}]`)?.dispatchEvent(event);
	return !event.defaultPrevented;
}

describe("a pen's eraser end (LESE-439.1 ac-4)", () => {
	it("rubs out what it touches whatever tool is picked, and its tip draws again", async () => {
		const store = marks();
		const geom = { pts: [4900, 5000, 5100, 5000] };
		store.add(0, { kind: "pen", color: "blue", width: "medium", geom, text: null });
		const style = { tool: "pen", color: "blue", width: "medium" };
		const drawing = { marks: store, rotation: 0, isOn: true, isHidden: false, style, reveal() {} };
		let arbiter: DrawArbiter | null = null;
		view = await render(
			<PageDrawingContext.Provider value={drawing as unknown as PageDrawing}>
				<Page
					onArbiter={(next) => {
						arbiter = next;
					}}
				/>
			</PageDrawingContext.Provider>,
		);
		tap(arbiter, { type: "pen", button: 5 });
		expect(store.marksOn(0)).toHaveLength(0);
		tap(arbiter, { type: "pen", button: 0 });
		expect(store.marksOn(0)).toHaveLength(1);
	});
});

describe("a press that has not moved yet (LESE-439.1)", () => {
	it.each([
		"pen",
		"text",
		"select",
	])("is a stroke under way with %s, so no key turns the page", async (tool) => {
		const store = marks();
		const style = { tool, color: "blue", width: "medium" };
		const drawing = { marks: store, rotation: 0, isOn: true, isHidden: false, style, reveal() {} };
		let arbiter: DrawArbiter | null = null as DrawArbiter | null;
		view = await render(
			<PageDrawingContext.Provider value={drawing as unknown as PageDrawing}>
				<Page
					onArbiter={(next) => {
						arbiter = next;
					}}
				/>
			</PageDrawingContext.Provider>,
		);
		const at = { id: 1, type: "pen", button: 0, width: 1, height: 1, time: 0, x: 200, y: 300 };
		arbiter?.down(at);
		expect(store.live()).not.toBeNull();
		arbiter?.up(at);
		expect(store.live()).toBeNull();
	});
});

describe("the mouse events a touch is followed by (LESE-432.2)", () => {
	it("leave the focus with the note the touch opened, and the next press takes it", async () => {
		const store = marks();
		const drawing = {
			marks: store,
			rotation: 0,
			isOn: true,
			isHidden: false,
			style: { tool: "text", color: "blue", width: "medium" },
			reveal: vi.fn(),
		} as unknown as PageDrawing;
		let arbiter: DrawArbiter | null = null;
		view = await render(
			<PageDrawingContext.Provider value={drawing}>
				<Page
					onArbiter={(next) => {
						arbiter = next;
					}}
				/>
			</PageDrawingContext.Provider>,
		);
		tap(arbiter);
		expect(store.note()).not.toBeNull();
		expect(mousedownMovesFocus()).toBe(false);
		window.dispatchEvent(new Event("pointerdown"));
		expect(mousedownMovesFocus()).toBe(true);
	});
});
