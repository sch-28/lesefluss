import { act, useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../../test/render";
import type { PageAction } from "../page-gestures";
import { createPageZoom } from "../page-zoom-store";
import { DOUBLE_TAP_MS, usePagePointers } from "../use-page-pointers";

function Page({
	onAction,
	tick,
	onTapAt,
}: {
	onAction: (action: PageAction) => void;
	tick: number;
	onTapAt?: (at: { x: number; y: number }) => boolean;
}) {
	const host = useRef<HTMLDivElement>(null);
	const zoom = useRef(createPageZoom()).current;
	const handlers = usePagePointers({
		host,
		stage: host,
		zoom,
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

async function openPage(
	onAction: (action: PageAction) => void,
	onTapAt?: (at: { x: number; y: number }) => boolean,
) {
	view = await render(<Page onAction={onAction} tick={0} onTapAt={onTapAt} />);
	const el = view.container.querySelector<HTMLElement>("[data-testid=page]");
	if (!el) throw new Error("no page");
	el.setPointerCapture = () => {};
	el.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 600 }) as DOMRect;
	return el;
}

describe("a tap on the page", () => {
	it("still acts when the page re-renders while it waits for a second tap", async () => {
		const onAction = vi.fn();
		const el = await openPage(onAction);
		await tapAt(el, 380);
		await view?.rerender(<Page onAction={onAction} tick={1} />);
		await wait(DOUBLE_TAP_MS + 20);
		expect(onAction).toHaveBeenCalledTimes(1);
		await wait(1000);
		await tapAt(el, 380);
		await wait(DOUBLE_TAP_MS + 20);
		expect(onAction).toHaveBeenCalledTimes(2);
	});

	it("a second quick tap elsewhere lets both act", async () => {
		const onAction = vi.fn();
		const el = await openPage(onAction);
		await tapAt(el, 380);
		await tapAt(el, 20);
		await wait(DOUBLE_TAP_MS + 20);
		expect(onAction).toHaveBeenCalledTimes(2);
	});
});

describe("a tap on a link", () => {
	const onLinkAt = (at: { x: number }) => at.x < 100;

	it("follows it at once instead of acting, and lets a tap beside it act", async () => {
		const onAction = vi.fn();
		const onTapAt = vi.fn(onLinkAt);
		const el = await openPage(onAction, onTapAt);
		await tapAt(el, 20);
		expect(onTapAt).toHaveBeenCalledWith({ x: 20, y: 300 });
		await wait(DOUBLE_TAP_MS + 20);
		expect(onAction).not.toHaveBeenCalled();
		await tapAt(el, 380);
		await wait(DOUBLE_TAP_MS + 20);
		expect(onAction).toHaveBeenCalledTimes(1);
	});

	it("drops a tap still waiting for a second one, so nothing turns after the jump", async () => {
		const onAction = vi.fn();
		const el = await openPage(onAction, onLinkAt);
		await tapAt(el, 380);
		await tapAt(el, 20);
		await wait(DOUBLE_TAP_MS + 20);
		expect(onAction).not.toHaveBeenCalled();
	});
});
