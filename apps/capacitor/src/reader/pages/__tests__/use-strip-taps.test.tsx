import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "@/test/render";
import { useStripTaps } from "../use-strip-taps";

function Strip(props: {
	onMiddleTap: () => void;
	onTapAt: (at: { x: number; y: number }) => boolean;
}) {
	const handlers = useStripTaps(false, props.onMiddleTap, () => {}, props.onTapAt);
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
});
