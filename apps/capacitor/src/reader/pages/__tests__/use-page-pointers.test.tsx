import { act, useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../../test/render";
import { DOUBLE_TAP_MS } from "../click-pairs";
import type { PageAction } from "../page-gestures";
import { createPageZoom, type PageZoomStore } from "../page-zoom-store";
import type { ZoomHold } from "../use-laid-zoom";
import { usePagePointers } from "../use-page-pointers";

function Page({
	onAction,
	tick,
	onTapAt,
	zoom,
	hold,
}: {
	onAction: (action: PageAction) => void;
	tick: number;
	onTapAt?: (at: { x: number; y: number }) => boolean;
	zoom: PageZoomStore;
	hold?: ZoomHold;
}) {
	const host = useRef<HTMLDivElement>(null);
	const handlers = usePagePointers({
		host,
		stage: host,
		zoom,
		hold,
		direction: "ltr",
		isEink: false,
		onAction,
		onTapAt,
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
) {
	zoom = createPageZoom();
	zoom.setFrame({ base: PAGE, box: PAGE });
	view = await render(<Page onAction={onAction} tick={0} onTapAt={onTapAt} zoom={zoom} />);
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
