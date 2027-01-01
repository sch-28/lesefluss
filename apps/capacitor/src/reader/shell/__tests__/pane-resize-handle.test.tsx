import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "@/test/render";
import { PaneResizeHandle } from "../pane-resize-handle";

let view: Rendered | undefined;
const onDrag = vi.fn();
const onCommit = vi.fn();
const handle = () => view?.container.querySelector("[role=separator]") as HTMLElement;
const pointer = (type: string, clientX: number) =>
	act(async () => {
		handle().dispatchEvent(
			new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, clientX }),
		);
	});
const press = async (key: string) => {
	const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
	await act(async () => {
		handle().dispatchEvent(event);
	});
	return event;
};

beforeEach(async () => {
	vi.stubGlobal("innerWidth", 1600);
	view = await render(<PaneResizeHandle widthPx={400} onDrag={onDrag} onCommit={onCommit} />);
	handle().setPointerCapture = () => {};
});
afterEach(() => {
	view?.unmount();
	view = undefined;
	vi.clearAllMocks();
	vi.unstubAllGlobals();
});

describe("the side pane's edge", () => {
	it("follows the pointer and commits once, on release", async () => {
		await pointer("pointerdown", 1200);
		await pointer("pointermove", 1150);
		await pointer("pointermove", 1100);
		expect(onDrag.mock.calls).toEqual([[450], [500]]);
		expect(onCommit).not.toHaveBeenCalled();
		await pointer("pointerup", 1100);
		expect(onCommit.mock.calls).toEqual([[500]]);
	});

	it("goes back when the drag is cancelled", async () => {
		await pointer("pointerdown", 1200);
		await pointer("pointermove", 1100);
		await pointer("pointercancel", 1100);
		expect(onDrag).toHaveBeenLastCalledWith(null);
		await pointer("pointerup", 1100);
		expect(onCommit).not.toHaveBeenCalled();
	});

	it("moves with the arrows and Home and End, and keeps those keys from the book", async () => {
		for (const [key, width] of [
			["ArrowLeft", 420],
			["ArrowRight", 380],
			["Home", 560],
			["End", 340],
		] as const) {
			const event = await press(key);
			expect(event.defaultPrevented, key).toBe(true);
			expect(onCommit, key).toHaveBeenLastCalledWith(width);
		}
		expect((await press("a")).defaultPrevented).toBe(false);
	});
});
