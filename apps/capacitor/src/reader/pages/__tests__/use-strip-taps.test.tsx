import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "@/test/render";
import { useDoubleTap } from "../use-double-tap";
import { DOUBLE_TAP_MS } from "../use-page-pointers";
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
