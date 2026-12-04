import { act, useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../../test/render";
import type { PageAction } from "../page-gestures";
import { createPageZoom, type PageZoomStore } from "../page-zoom-store";
import type { ZoomHold } from "../use-laid-zoom";
import { DOUBLE_TAP_MS, usePagePointers } from "../use-page-pointers";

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
