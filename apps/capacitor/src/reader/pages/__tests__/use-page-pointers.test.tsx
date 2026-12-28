import { act, useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LONG_PRESS_MS } from "@/pages/reader/long-press";
import { type Rendered, render } from "../../../test/render";
import { DOUBLE_TAP_MS } from "../click-pairs";
import { type DrawArbiter, drawArbiter } from "../marks/draw-arbiter";
import type { PageAction } from "../page-gestures";
import type { PageSelectInput } from "../page-selection";
import { createPageZoom, type PageZoomStore } from "../page-zoom-store";
import type { ZoomHold } from "../use-laid-zoom";
import type { PageDragInput } from "../use-page-drag";
import { usePagePointers } from "../use-page-pointers";
import { useWordPress } from "../use-word-press";

function Page({
	onAction,
	tick,
	onTapAt,
	zoom,
	hold,
	drag,
	draw,
	select,
	onHold,
}: {
	onAction: (action: PageAction) => void;
	tick: number;
	onTapAt?: (at: { x: number; y: number }) => boolean;
	zoom: PageZoomStore;
	hold?: ZoomHold;
	drag?: PageDragInput;
	draw?: DrawArbiter;
	select?: PageSelectInput;
	onHold?: (at: { x: number; y: number }) => boolean;
}) {
	const host = useRef<HTMLDivElement>(null);
	const words = useWordPress(select, onHold);
	const handlers = usePagePointers({
		host,
		stage: host,
		zoom,
		hold,
		direction: "ltr",
		isEink: false,
		onAction,
		onTapAt,
		drag,
		draw,
		words,
	});
	return <div ref={host} data-tick={tick} data-testid="page" {...handlers} />;
}

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
});

const wait = (ms: number) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));

async function tapAt(el: HTMLElement, x: number) {
	await act(async () => {
		for (const type of ["pointerdown", "pointerup"])
			el.dispatchEvent(
				new PointerEvent(type, {
					bubbles: true,
					button: 0,
					pointerId: 1,
					clientX: x,
					clientY: 300,
				}),
			);
	});
}

const PAGE = { width: 400, height: 600 };
let zoom: PageZoomStore;

async function openPage(
	onAction: (action: PageAction) => void,
	onTapAt?: (at: { x: number; y: number }) => boolean,
	drag?: PageDragInput,
	draw?: DrawArbiter,
	select?: PageSelectInput,
) {
	zoom = createPageZoom();
	zoom.setFrame({ base: PAGE, box: PAGE });
	view = await render(
		<Page
			onAction={onAction}
			tick={0}
			onTapAt={onTapAt}
			zoom={zoom}
			drag={drag}
			draw={draw}
			select={select}
		/>,
	);
	const el = view.container.querySelector<HTMLElement>("[data-testid=page]");
	if (!el) throw new Error("no page");
	el.setPointerCapture = () => {};
	el.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 600 }) as DOMRect;
	return el;
}

const MIDDLE = 200;
const FORWARD = 380;
const BACK = 20;

describe("a tap in a turn zone", () => {
	it("turns once no second tap came", async () => {
		const onAction = vi.fn();
		const el = await openPage(onAction);
		await tapAt(el, FORWARD);
		expect(onAction).not.toHaveBeenCalled();
		await wait(DOUBLE_TAP_MS + 20);
		expect(onAction.mock.calls).toEqual([[{ kind: "turn", by: 1 }]]);
		expect(zoom.get().zoom).toBe(1);
	});

	it.each([
		["forward", FORWARD],
		["back", BACK],
	])("twice quickly in the %s zone zooms at that point and turns no page (LESE-348)", async (_, x) => {
		const onAction = vi.fn();
		const el = await openPage(onAction);
		await tapAt(el, x);
		await tapAt(el, x);
		await wait(DOUBLE_TAP_MS + 20);
		expect(onAction).not.toHaveBeenCalled();
		expect(zoom.get().zoom).toBe(2);
		expect(Math.sign(zoom.get().centre.x - 0.5), "the zoom moves toward the tapped side").toBe(
			Math.sign(x - PAGE.width / 2),
		);
	});

	it("taps in both zones quickly turn back, then forward", async () => {
		const onAction = vi.fn();
		const el = await openPage(onAction);
		await tapAt(el, BACK);
		await tapAt(el, FORWARD);
		expect(onAction.mock.calls).toEqual([[{ kind: "turn", by: -1 }]]);
		await wait(DOUBLE_TAP_MS + 20);
		expect(onAction.mock.calls).toEqual([[{ kind: "turn", by: -1 }], [{ kind: "turn", by: 1 }]]);
		expect(zoom.get().zoom).toBe(1);
	});
});

describe("a tap in the middle", () => {
	it("toggles the bars once no second tap came", async () => {
		const onAction = vi.fn();
		const el = await openPage(onAction);
		await tapAt(el, MIDDLE);
		expect(onAction).not.toHaveBeenCalled();
		await wait(DOUBLE_TAP_MS + 20);
		expect(onAction).toHaveBeenCalledWith({ kind: "bars" });
	});

	it("twice quickly zooms instead of toggling the bars", async () => {
		const onAction = vi.fn();
		const el = await openPage(onAction);
		await tapAt(el, MIDDLE);
		await tapAt(el, MIDDLE);
		await wait(DOUBLE_TAP_MS + 20);
		expect(onAction).not.toHaveBeenCalled();
		expect(zoom.get().zoom).toBe(2);
	});

	it("still acts when the page re-renders while it waits for a second tap", async () => {
		const onAction = vi.fn();
		const el = await openPage(onAction);
		await tapAt(el, MIDDLE);
		await view?.rerender(<Page onAction={onAction} tick={1} zoom={zoom} />);
		await wait(DOUBLE_TAP_MS + 20);
		expect(onAction).toHaveBeenCalledTimes(1);
		await wait(1000);
		await tapAt(el, MIDDLE);
		await wait(DOUBLE_TAP_MS + 20);
		expect(onAction).toHaveBeenCalledTimes(2);
	});

	it("followed quickly by a turn-zone tap lets both act", async () => {
		const onAction = vi.fn();
		const el = await openPage(onAction);
		await tapAt(el, MIDDLE);
		await tapAt(el, FORWARD);
		expect(onAction.mock.calls).toEqual([[{ kind: "bars" }]]);
		await wait(DOUBLE_TAP_MS + 20);
		expect(onAction.mock.calls).toEqual([[{ kind: "bars" }], [{ kind: "turn", by: 1 }]]);
	});
});

describe("a tap on a link", () => {
	const onLinkAt = (at: { x: number }) => at.x < 100;

	it("follows it at once instead of acting, and lets a tap beside it act", async () => {
		const onAction = vi.fn();
		const onTapAt = vi.fn(onLinkAt);
		const el = await openPage(onAction, onTapAt);
		await tapAt(el, BACK);
		expect(onTapAt).toHaveBeenCalledWith({ x: BACK, y: 300 });
		await wait(DOUBLE_TAP_MS + 20);
		expect(onAction).not.toHaveBeenCalled();
		await tapAt(el, FORWARD);
		await wait(DOUBLE_TAP_MS + 20);
		expect(onAction).toHaveBeenCalledTimes(1);
	});

	it("drops a tap still waiting for a second one, so the bars do not toggle after the jump", async () => {
		const onAction = vi.fn();
		const el = await openPage(onAction, onLinkAt);
		await tapAt(el, MIDDLE);
		await tapAt(el, BACK);
		await wait(DOUBLE_TAP_MS + 20);
		expect(onAction).not.toHaveBeenCalled();
	});
});

describe("holding the sharp redraw while the page moves (LESE-347)", () => {
	it("holds from the first finger down until the last is up, and lifts the moment a pinch ends", async () => {
		const hold = { hold: vi.fn(), lift: vi.fn(), holdForWheel: vi.fn() };
		zoom = createPageZoom();
		zoom.setFrame({ base: PAGE, box: PAGE });
		view = await render(<Page onAction={() => {}} tick={0} zoom={zoom} hold={hold} />);
		const el = view.container.querySelector<HTMLElement>("[data-testid=page]");
		if (!el) throw new Error("no page");
		el.setPointerCapture = () => {};
		el.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 600 }) as DOMRect;
		const pointer = (type: string, pointerId: number, x: number) =>
			act(() => {
				el.dispatchEvent(
					new PointerEvent(type, { bubbles: true, button: 0, pointerId, clientX: x, clientY: 300 }),
				);
			});
		await pointer("pointerdown", 1, 150);
		await pointer("pointerdown", 2, 250);
		expect(hold.hold).toHaveBeenCalled();
		await pointer("pointermove", 2, 350);
		expect(zoom.get().zoom).toBeGreaterThan(1);
		expect(hold.lift).not.toHaveBeenCalled();
		await pointer("pointerup", 2, 350);
		expect(hold.lift, "the pinch's end lays out at once").toHaveBeenCalledOnce();
		await wait(DOUBLE_TAP_MS + 20);
		await pointer("pointerup", 1, 150);
		expect(hold.lift).toHaveBeenCalledTimes(2);

		await act(() => {
			el.dispatchEvent(new WheelEvent("wheel", { deltaY: 40, cancelable: true }));
		});
		expect(hold.holdForWheel, "a wheel has no end event").toHaveBeenCalledOnce();
	});
});

async function mouse(el: HTMLElement, type: string, x: number, y = 300, timeStamp?: number) {
	const event = new PointerEvent(type, {
		bubbles: true,
		button: 0,
		pointerId: 1,
		pointerType: "mouse",
		clientX: x,
		clientY: y,
	});
	if (timeStamp !== undefined) Object.defineProperty(event, "timeStamp", { value: timeStamp });
	await act(async () => {
		el.dispatchEvent(event);
	});
}

/** The clicks' own clock, so a slow test worker never parts a quick pair. */
let clickClock = 0;

async function clickAt(el: HTMLElement, x: number) {
	clickClock += 50;
	await mouse(el, "pointerdown", x, 300, clickClock);
	await mouse(el, "pointerup", x, 300, clickClock + 10);
}

describe("a mouse click (LESE-359)", () => {
	it("shows the bars at once, with no double tap's wait", async () => {
		const onAction = vi.fn();
		const el = await openPage(onAction);
		await clickAt(el, MIDDLE);
		expect(onAction.mock.calls).toEqual([[{ kind: "bars" }]]);
	});

	it("turns at once, each of two quick clicks a page", async () => {
		const onAction = vi.fn();
		const el = await openPage(onAction);
		await clickAt(el, FORWARD);
		await clickAt(el, FORWARD);
		expect(onAction.mock.calls).toEqual([[{ kind: "turn", by: 1 }], [{ kind: "turn", by: 1 }]]);
		expect(zoom.get().zoom).toBe(1);
	});

	it("twice quickly in the middle zooms and leaves the bars as they were", async () => {
		const onAction = vi.fn();
		const el = await openPage(onAction);
		await clickAt(el, MIDDLE);
		await clickAt(el, MIDDLE);
		expect(onAction.mock.calls).toEqual([[{ kind: "bars" }], [{ kind: "bars" }]]);
		expect(zoom.get().zoom).toBe(2);
		await clickAt(el, MIDDLE);
		expect(onAction, "a third click is a click again").toHaveBeenCalledTimes(3);
		expect(zoom.get().zoom).toBe(2);
	});

	it("twice in the middle with a pause toggles the bars twice and zooms nothing", async () => {
		const onAction = vi.fn();
		const el = await openPage(onAction);
		await clickAt(el, MIDDLE);
		clickClock += DOUBLE_TAP_MS;
		await clickAt(el, MIDDLE);
		expect(onAction).toHaveBeenCalledTimes(2);
		expect(zoom.get().zoom).toBe(1);
	});

	it("follows a link under it instead", async () => {
		const onAction = vi.fn();
		const el = await openPage(onAction, (at) => at.x < 100);
		await clickAt(el, BACK);
		expect(onAction).not.toHaveBeenCalled();
	});
	it("twice quickly on a word in a turn zone turns twice and selects nothing on the turned-to page (LESE-413.8)", async () => {
		const onAction = vi.fn();
		const select = {
			isOpen: () => false,
			isOnWord: () => true,
			begin: vi.fn(() => true),
			extend: vi.fn(),
			settle: vi.fn(),
			close: vi.fn(),
		} satisfies PageSelectInput;
		const el = await openPage(onAction, undefined, undefined, undefined, select);
		await clickAt(el, FORWARD);
		await clickAt(el, FORWARD);
		expect(onAction.mock.calls).toEqual([[{ kind: "turn", by: 1 }], [{ kind: "turn", by: 1 }]]);
		expect(select.begin).not.toHaveBeenCalled();
		await clickAt(el, MIDDLE);
		await clickAt(el, MIDDLE);
		expect(
			select.begin,
			"in the middle a double click on a word still selects it",
		).toHaveBeenCalledOnce();
	});
});

describe("a mouse drag (LESE-358)", () => {
	it("pans a zoomed page with the pointer", async () => {
		const el = await openPage(() => {});
		zoom.set({ zoom: 2, centre: { x: 0.5, y: 0.5 } });
		const before = zoom.get().centre;
		await mouse(el, "pointerdown", 200, 300);
		await mouse(el, "pointermove", 150, 250);
		const after = zoom.get().centre;
		await mouse(el, "pointerup", 150, 250);
		expect(after.x - before.x).toBeCloseTo(50 / 800);
		expect(after.y - before.y).toBeCloseTo(50 / 1200);
	});
});

describe("Ctrl + wheel", () => {
	// happy-dom's WheelEvent drops the modifier and pointer fields of its init.
	const ctrlWheel = (el: HTMLElement, deltaY: number) =>
		act(() => {
			const event = new WheelEvent("wheel", { deltaY, cancelable: true });
			for (const [key, value] of Object.entries({ ctrlKey: true, clientX: 200, clientY: 300 }))
				Object.defineProperty(event, key, { value });
			el.dispatchEvent(event);
		});

	it("zooms a notch by 10 %, out below fit too, and does not settle it back to fit (LESE-358)", async () => {
		const hold = { hold: vi.fn(), lift: vi.fn(), holdForWheel: vi.fn() };
		zoom = createPageZoom();
		zoom.setFrame({ base: PAGE, box: PAGE });
		view = await render(<Page onAction={() => {}} tick={0} zoom={zoom} hold={hold} />);
		const el = view.container.querySelector<HTMLElement>("[data-testid=page]") as HTMLElement;
		el.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 600 }) as DOMRect;
		await ctrlWheel(el, -100);
		expect(zoom.get().zoom).toBeCloseTo(1.1);
		expect(hold.holdForWheel).toHaveBeenLastCalledWith(undefined);
		await ctrlWheel(el, 100);
		await ctrlWheel(el, 100);
		expect(zoom.get().zoom).toBeCloseTo(1 / 1.1);
		await ctrlWheel(el, -4);
		expect(hold.holdForWheel, "a trackpad pinch settles at the pointer").toHaveBeenLastCalledWith({
			x: 200,
			y: 300,
		});
	});
});

describe("a drag the page follows (LESE-295)", () => {
	const dragInput = (begins = true) => ({
		begin: vi.fn(() => begins),
		move: vi.fn(),
		end: vi.fn(),
		cancel: vi.fn(),
	});
	const finger = (el: HTMLElement, type: string, x: number, pointerId = 1, y = 300) =>
		act(async () => {
			el.dispatchEvent(
				new PointerEvent(type, { bubbles: true, button: 0, pointerId, clientX: x, clientY: y }),
			);
		});

	it("a sideways drag from a page at fit holds the turn: it follows each move and decides on release", async () => {
		const onAction = vi.fn();
		const drag = dragInput();
		const el = await openPage(onAction, undefined, drag);
		await finger(el, "pointerdown", 300);
		await finger(el, "pointermove", 270);
		await finger(el, "pointermove", 150);
		await finger(el, "pointerup", 150);
		expect(drag.begin).toHaveBeenCalledWith(1);
		expect(drag.move.mock.calls.map(([dx]) => dx)).toEqual([-30, -150]);
		expect(drag.end).toHaveBeenCalledWith(-150, expect.any(Number));
		expect(onAction).not.toHaveBeenCalled();
		expect(zoom.get().zoom).toBe(1);
	});

	it("a slow drag reports the finger's speed over its last move, and none after it rested", async () => {
		const drag = dragInput();
		const el = await openPage(() => {}, undefined, drag);
		const at = (type: string, x: number, timeStamp: number) =>
			act(async () => {
				const event = new PointerEvent(type, {
					bubbles: true,
					button: 0,
					pointerId: 1,
					clientX: x,
					clientY: 300,
				});
				Object.defineProperty(event, "timeStamp", { value: timeStamp });
				el.dispatchEvent(event);
			});
		await at("pointerdown", 300, 0);
		await at("pointermove", 280, 100);
		await at("pointermove", 260, 200);
		await at("pointerup", 260, 220);
		expect(drag.end).toHaveBeenLastCalledWith(-40, -0.2);
		await at("pointerdown", 300, 1000);
		await at("pointermove", 250, 1010);
		await at("pointerup", 250, 1300);
		expect(drag.end).toHaveBeenLastCalledWith(-50, 0);
	});

	it("a zoomed page not at its edge pans instead; a vertical drag holds nothing", async () => {
		const drag = dragInput();
		const el = await openPage(() => {}, undefined, drag);
		zoom.set({ zoom: 2, centre: { x: 0.5, y: 0.5 } });
		await finger(el, "pointerdown", 300);
		await finger(el, "pointermove", 200);
		await finger(el, "pointerup", 200);
		expect(zoom.get().centre.x).toBeGreaterThan(0.5);
		zoom.set({ zoom: 1, centre: { x: 0, y: 0 } });
		await finger(el, "pointerdown", 200, 1, 100);
		await finger(el, "pointermove", 190, 1, 300);
		await finger(el, "pointerup", 190, 1, 300);
		expect(drag.begin).not.toHaveBeenCalled();
	});

	it("a second finger slides the held page back", async () => {
		const drag = dragInput();
		const el = await openPage(() => {}, undefined, drag);
		await finger(el, "pointerdown", 300);
		await finger(el, "pointermove", 250);
		await finger(el, "pointerdown", 100, 2);
		expect(drag.cancel).toHaveBeenCalledOnce();
		await finger(el, "pointerup", 100, 2);
		await finger(el, "pointerup", 250);
		expect(drag.end).not.toHaveBeenCalled();
	});

	it("where the page cannot follow, the swipe turns on release as before", async () => {
		const onAction = vi.fn();
		const drag = dragInput(false);
		const el = await openPage(onAction, undefined, drag);
		await finger(el, "pointerdown", 300);
		await finger(el, "pointermove", 270);
		await finger(el, "pointermove", 150);
		await finger(el, "pointerup", 150);
		expect(drag.move).not.toHaveBeenCalled();
		expect(onAction).toHaveBeenCalledWith({ kind: "turn", by: 1 });
	});
});

describe("drawing on the page (LESE-297)", () => {
	const strokes = () => {
		const sink = { begin: vi.fn(() => true), extend: vi.fn(), end: vi.fn(), cancel: vi.fn() };
		return { sink, draw: drawArbiter(sink) };
	};
	const touch = (el: HTMLElement, type: string, x: number, pointerId = 1, pointerType = "touch") =>
		act(async () => {
			el.dispatchEvent(
				new PointerEvent(type, {
					bubbles: true,
					button: 0,
					pointerId,
					pointerType,
					clientX: x,
					clientY: 300,
				}),
			);
		});

	it("C12: a stroke, a tap or a swipe in a turn zone turns no page, follows no link and moves no view", async () => {
		const onAction = vi.fn();
		const onTapAt = vi.fn(() => true);
		const { sink, draw } = strokes();
		const el = await openPage(onAction, onTapAt, undefined, draw);
		await touch(el, "pointerdown", FORWARD);
		await touch(el, "pointerup", FORWARD);
		await touch(el, "pointerdown", 350);
		await touch(el, "pointermove", 200);
		await touch(el, "pointermove", 40);
		await touch(el, "pointerup", 40);
		await wait(DOUBLE_TAP_MS + 20);
		expect(onAction).not.toHaveBeenCalled();
		expect(onTapAt).not.toHaveBeenCalled();
		expect(sink.end).toHaveBeenCalledTimes(2);
		expect(sink.extend).toHaveBeenCalledTimes(2);
		expect(zoom.get()).toMatchObject({ zoom: 1 });
	});

	it("LESE-413.11 ac-2: a tap still waiting for its double as drawing begins turns no page", async () => {
		const onAction = vi.fn();
		const el = await openPage(onAction);
		await tapAt(el, FORWARD);
		await view?.rerender(<Page onAction={onAction} tick={0} zoom={zoom} draw={strokes().draw} />);
		await wait(DOUBLE_TAP_MS + 20);
		expect(onAction).not.toHaveBeenCalled();
	});

	it("a second finger soon after the stroke began drops it and zooms with both", async () => {
		const onAction = vi.fn();
		const { sink, draw } = strokes();
		const el = await openPage(onAction, undefined, undefined, draw);
		await touch(el, "pointerdown", 150, 1);
		await touch(el, "pointerdown", 250, 2);
		await touch(el, "pointermove", 100, 1);
		await touch(el, "pointermove", 300, 2);
		await touch(el, "pointerup", 100, 1);
		await touch(el, "pointerup", 300, 2);
		expect(sink.cancel).toHaveBeenCalledOnce();
		expect(sink.end).not.toHaveBeenCalled();
		expect(zoom.get().zoom).toBeGreaterThan(1);
		expect(onAction).not.toHaveBeenCalled();
	});

	it("a finger that only pans, once a pen was seen, turns no page and follows no link on release", async () => {
		const onAction = vi.fn();
		const onTapAt = vi.fn(() => true);
		const { sink, draw } = strokes();
		const el = await openPage(onAction, onTapAt, undefined, draw);
		await touch(el, "pointerdown", 150, 9, "pen");
		await touch(el, "pointerup", 150, 9, "pen");
		await touch(el, "pointerdown", FORWARD, 1);
		await touch(el, "pointerup", FORWARD, 1);
		await touch(el, "pointerdown", 350, 2);
		await touch(el, "pointermove", 200, 2);
		await touch(el, "pointermove", 40, 2);
		await touch(el, "pointerup", 40, 2);
		await wait(DOUBLE_TAP_MS + 20);
		expect(sink.begin).toHaveBeenCalledOnce();
		expect(onAction).not.toHaveBeenCalled();
		expect(onTapAt).not.toHaveBeenCalled();
	});

	it("a hand that lands before the pen moves no view while the pen draws", async () => {
		const { sink, draw } = strokes();
		const el = await openPage(vi.fn(), undefined, undefined, draw);
		await touch(el, "pointerdown", 150, 9, "pen");
		await touch(el, "pointerup", 150, 9, "pen");
		await touch(el, "pointerdown", 150, 1);
		await touch(el, "pointerdown", 250, 2);
		const before = zoom.get();
		await touch(el, "pointerdown", 200, 9, "pen");
		await touch(el, "pointermove", 100, 1);
		await touch(el, "pointermove", 300, 2);
		await touch(el, "pointermove", 220, 9, "pen");
		await touch(el, "pointerup", 220, 9, "pen");
		expect(sink.end).toHaveBeenCalledTimes(2);
		expect(zoom.get()).toEqual(before);
	});
});

describe("a finger held on the page (LESE-433)", () => {
	const HOLD = LONG_PRESS_MS + 40;
	const finger = (el: HTMLElement, type: string, x: number, pointerId = 1, y = 300) =>
		act(async () => {
			el.dispatchEvent(
				new PointerEvent(type, {
					bubbles: true,
					button: 0,
					pointerId,
					pointerType: "touch",
					clientX: x,
					clientY: y,
				}),
			);
		});
	const onAction = vi.fn();
	const onHold = vi.fn((_: { x: number; y: number }) => true);
	async function openHeld(props: { drag?: PageDragInput; onTapAt?: () => boolean } = {}) {
		onAction.mockClear();
		onHold.mockClear();
		zoom = createPageZoom();
		zoom.setFrame({ base: PAGE, box: PAGE });
		view = await render(
			<Page onAction={onAction} tick={0} zoom={zoom} onHold={onHold} {...props} />,
		);
		const el = view.container.querySelector<HTMLElement>("[data-testid=page]") as HTMLElement;
		el.setPointerCapture = () => {};
		el.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 600 }) as DOMRect;
		return el;
	}

	it.each([
		["a turn zone", FORWARD],
		["the middle", MIDDLE],
	])("in %s opens the menu, and its release turns, taps and follows nothing", async (_, x) => {
		const onTapAt = vi.fn(() => true);
		const el = await openHeld({ onTapAt });
		await finger(el, "pointerdown", x);
		await wait(HOLD);
		expect(onHold.mock.calls).toEqual([[{ x, y: 300 }]]);
		await finger(el, "pointerup", x);
		await wait(DOUBLE_TAP_MS + 20);
		expect(onAction).not.toHaveBeenCalled();
		expect(onTapAt).not.toHaveBeenCalled();
	});

	it("neither pans nor drags a turn after the menu opened", async () => {
		const drag = { begin: vi.fn(() => true), move: vi.fn(), end: vi.fn(), cancel: vi.fn() };
		const el = await openHeld({ drag });
		zoom.set({ zoom: 2, centre: { x: 0.5, y: 0.5 } });
		await finger(el, "pointerdown", 200);
		await wait(HOLD);
		await finger(el, "pointermove", 60);
		await finger(el, "pointerup", 60);
		expect(zoom.get().centre).toEqual({ x: 0.5, y: 0.5 });
		expect(drag.begin).not.toHaveBeenCalled();
		expect(onAction).not.toHaveBeenCalled();
	});

	it("that moves first pans a zoomed page however long it then rests", async () => {
		const el = await openHeld();
		zoom.set({ zoom: 2, centre: { x: 0.5, y: 0.5 } });
		await finger(el, "pointerdown", 200);
		await finger(el, "pointermove", 160);
		await wait(HOLD);
		await finger(el, "pointermove", 120);
		await finger(el, "pointerup", 120);
		expect(onHold).not.toHaveBeenCalled();
		expect(zoom.get().centre.x - 0.5).toBeCloseTo(80 / 800);
	});

	it("that moves first drags a page at fit to its turn", async () => {
		const drag = { begin: vi.fn(() => true), move: vi.fn(), end: vi.fn(), cancel: vi.fn() };
		const el = await openHeld({ drag });
		await finger(el, "pointerdown", 300);
		await finger(el, "pointermove", 200);
		await wait(HOLD);
		await finger(el, "pointerup", 200);
		expect(onHold).not.toHaveBeenCalled();
		expect(drag.end).toHaveBeenCalledOnce();
	});

	it("joined by a second finger pinches and opens nothing", async () => {
		const el = await openHeld();
		await finger(el, "pointerdown", 150);
		await finger(el, "pointerdown", 250, 2);
		await wait(HOLD);
		await finger(el, "pointermove", 350, 2);
		expect(onHold).not.toHaveBeenCalled();
		expect(zoom.get().zoom).toBeGreaterThan(1);
	});
});
