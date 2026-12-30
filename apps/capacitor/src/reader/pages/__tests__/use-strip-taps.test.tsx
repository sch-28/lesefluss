import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "@/test/render";
import { TapZones } from "@/utils/tap-zones";
import { DOUBLE_TAP_MS } from "../click-pairs";
import { useDoubleTap } from "../use-double-tap";
import { useStripTaps } from "../use-strip-taps";

function Strip(props: {
	onMiddleTap: () => void;
	onTapAt: (at: { x: number; y: number }) => boolean;
	onDoubleTap?: (at: { x: number; y: number }) => void;
}) {
	const tap = useDoubleTap(props.onMiddleTap, props.onDoubleTap);
	const handlers = useStripTaps(false, tap, () => {}, props.onTapAt);
	return (
		<div data-testid="strip" {...handlers}>
			<button type="button">Read next</button>
		</div>
	);
}

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
});

async function tapAt(el: HTMLElement, x: number, toX = x) {
	await act(async () => {
		for (const [type, at] of [
			["pointerdown", x],
			["pointerup", toX],
		] as const)
			el.dispatchEvent(
				new PointerEvent(type, { bubbles: true, isPrimary: true, clientX: at, clientY: 300 }),
			);
	});
}

describe("a tap in the scroll strip", () => {
	it("follows a link under it instead of showing the bars, and nothing on a scroll", async () => {
		const onMiddleTap = vi.fn();
		const onTapAt = vi.fn((at: { x: number }) => at.x < 100);
		view = await render(<Strip onMiddleTap={onMiddleTap} onTapAt={onTapAt} />);
		const el = view.container.querySelector<HTMLElement>("[data-testid=strip]") as HTMLElement;
		await tapAt(el, 20);
		expect(onTapAt).toHaveBeenCalledWith({ x: 20, y: 300 });
		expect(onMiddleTap).not.toHaveBeenCalled();
		await tapAt(el, 300);
		expect(onMiddleTap).toHaveBeenCalledTimes(1);
		onTapAt.mockClear();
		await tapAt(el, 20, 200);
		expect(onTapAt).not.toHaveBeenCalled();
	});

	it("leaves a tap on a button in it to the button", async () => {
		const onMiddleTap = vi.fn();
		const onTapAt = vi.fn(() => false);
		view = await render(<Strip onMiddleTap={onMiddleTap} onTapAt={onTapAt} />);
		await tapAt(view.container.querySelector("button") as HTMLElement, 300);
		expect(onTapAt).not.toHaveBeenCalled();
		expect(onMiddleTap).not.toHaveBeenCalled();
	});

	it("with a double tap: two taps close together zoom and show no bars, one tap shows them once the wait is over", async () => {
		vi.useFakeTimers();
		try {
			const onMiddleTap = vi.fn();
			const onDoubleTap = vi.fn();
			view = await render(
				<Strip onMiddleTap={onMiddleTap} onTapAt={() => false} onDoubleTap={onDoubleTap} />,
			);
			const el = view.container.querySelector<HTMLElement>("[data-testid=strip]") as HTMLElement;
			await tapAt(el, 200);
			await tapAt(el, 210);
			expect(onDoubleTap).toHaveBeenCalledWith({ x: 210, y: 300 });
			await act(async () => void vi.advanceTimersByTime(DOUBLE_TAP_MS));
			expect(onMiddleTap).not.toHaveBeenCalled();

			await tapAt(el, 200);
			expect(onMiddleTap).not.toHaveBeenCalled();
			await act(async () => void vi.advanceTimersByTime(DOUBLE_TAP_MS));
			expect(onMiddleTap).toHaveBeenCalledTimes(1);

			await tapAt(el, 50);
			await tapAt(el, 300);
			expect(onDoubleTap).toHaveBeenCalledTimes(1);
			expect(onMiddleTap, "the first of two taps far apart acts at once").toHaveBeenCalledTimes(2);
			await act(async () => void vi.advanceTimersByTime(DOUBLE_TAP_MS));
			expect(onMiddleTap, "and the second once its wait is over").toHaveBeenCalledTimes(3);
		} finally {
			vi.useRealTimers();
		}
	});
});

async function mouse(el: HTMLElement, type: string, x: number, y = 300, timeStamp?: number) {
	const event = new PointerEvent(type, {
		bubbles: true,
		isPrimary: true,
		button: 0,
		pointerId: 1,
		pointerType: "mouse",
		clientX: x,
		clientY: y,
	});
	// The clicks' own clock, so a slow test worker never parts a quick pair.
	if (timeStamp !== undefined) Object.defineProperty(event, "timeStamp", { value: timeStamp });
	await act(async () => {
		el.dispatchEvent(event);
	});
}

async function openStrip(props: Partial<Parameters<typeof Strip>[0]> = {}) {
	const onMiddleTap = vi.fn();
	const onDoubleTap = vi.fn();
	view = await render(
		<Strip onMiddleTap={onMiddleTap} onTapAt={() => false} onDoubleTap={onDoubleTap} {...props} />,
	);
	const el = view.container.querySelector<HTMLElement>("[data-testid=strip]") as HTMLElement;
	el.setPointerCapture = () => {};
	return { el, onMiddleTap, onDoubleTap };
}

describe("a mouse in the scroll strip", () => {
	it("shows the bars at once on a click; a second click nearby puts them back and zooms (LESE-359)", async () => {
		const { el, onMiddleTap, onDoubleTap } = await openStrip();
		await mouse(el, "pointerdown", 200, 300, 1000);
		await mouse(el, "pointerup", 200, 300, 1010);
		expect(onMiddleTap).toHaveBeenCalledTimes(1);
		await mouse(el, "pointerdown", 205, 300, 1100);
		await mouse(el, "pointerup", 205, 300, 1110);
		expect(onMiddleTap).toHaveBeenCalledTimes(2);
		expect(onDoubleTap).toHaveBeenCalledWith({ x: 205, y: 300 });
	});

	it("drags the strip with the pointer and shows no bars for it (LESE-358)", async () => {
		const { el, onMiddleTap } = await openStrip();
		let top = 500;
		let left = 40;
		Object.defineProperty(el, "scrollTop", {
			get: () => top,
			set(y: number) {
				top = y;
			},
		});
		Object.defineProperty(el, "scrollLeft", {
			get: () => left,
			set(x: number) {
				left = x;
			},
		});
		await mouse(el, "pointerdown", 200, 300);
		await mouse(el, "pointermove", 180, 200);
		expect({ top, left }).toEqual({ top: 600, left: 60 });
		expect(el.style.cursor).toBe("grabbing");
		await mouse(el, "pointerup", 180, 200);
		expect(el.style.cursor).toBe("");
		expect(onMiddleTap).not.toHaveBeenCalled();
	});

	it("leaves a finger's drag to the native scroll", async () => {
		const { el } = await openStrip();
		const set = vi.fn();
		Object.defineProperty(el, "scrollTop", { get: () => 0, set, configurable: true });
		await act(async () => {
			for (const [type, y] of [
				["pointerdown", 300],
				["pointermove", 200],
				["pointerup", 200],
			] as const)
				el.dispatchEvent(
					new PointerEvent(type, {
						bubbles: true,
						isPrimary: true,
						pointerType: "touch",
						clientX: 200,
						clientY: y,
					}),
				);
		});
		expect(set).not.toHaveBeenCalled();
	});
});

function EinkStrip({ onStep }: { onStep: (by: 1 | -1) => void }) {
	const handlers = useStripTaps(true, () => {}, onStep);
	return <div data-testid="strip" {...handlers} />;
}

describe("a tap on an e-ink strip", () => {
	it("steps by the tap-zone preset, and as today without one", async () => {
		const onStep = vi.fn();
		const at = async (x: number) => {
			const el = view?.container.querySelector<HTMLElement>("[data-testid=strip]") as HTMLElement;
			el.getBoundingClientRect = () => ({ left: 0, width: 300 }) as DOMRect;
			await tapAt(el, x);
		};
		view = await render(<EinkStrip onStep={onStep} />);
		await at(20);
		await at(280);
		expect(onStep.mock.calls).toEqual([[-1], [1]]);
		view.unmount();
		onStep.mockClear();
		view = await render(
			<TapZones.Provider value="swapped">
				<EinkStrip onStep={onStep} />
			</TapZones.Provider>,
		);
		await at(20);
		await at(280);
		expect(onStep.mock.calls).toEqual([[1], [-1]]);
	});
});
