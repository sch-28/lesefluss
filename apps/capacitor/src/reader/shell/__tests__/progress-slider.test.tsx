import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "@/test/render";
import { progressKeyTarget } from "../progress-keys";
import { ProgressSlider } from "../progress-slider";

const chapters = [0, 300, 700] as const;

describe("progress slider keys (LESE-255)", () => {
	it("move a percent per arrow, a chapter per page key, to the ends with Home and End, clamped", () => {
		expect(progressKeyTarget("ArrowRight", 500, 1000, chapters)).toBe(510);
		expect(progressKeyTarget("ArrowUp", 500, 1000, chapters)).toBe(510);
		expect(progressKeyTarget("ArrowLeft", 500, 1000, chapters)).toBe(490);
		expect(progressKeyTarget("ArrowDown", 5, 1000, chapters)).toBe(0);
		expect(progressKeyTarget("ArrowRight", 995, 1000, chapters)).toBe(999);
		expect(progressKeyTarget("PageDown", 500, 1000, chapters)).toBe(700);
		expect(progressKeyTarget("PageDown", 800, 1000, chapters)).toBe(999);
		expect(progressKeyTarget("PageUp", 500, 1000, chapters)).toBe(300);
		expect(progressKeyTarget("PageUp", 300, 1000, chapters)).toBe(0);
		expect(progressKeyTarget("Home", 500, 1000, chapters)).toBe(0);
		expect(progressKeyTarget("End", 500, 1000, chapters)).toBe(999);
		expect(progressKeyTarget("a", 500, 1000, chapters)).toBeNull();
	});
});

let view: Rendered | null = null;
afterEach(() => {
	view?.unmount();
	view = null;
});

const press = (el: HTMLElement, key: string, init: KeyboardEventInit = {}) => {
	const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
	act(() => {
		el.dispatchEvent(event);
	});
	return event;
};

const mount = async (onJump: (word: number) => void) => {
	view = await render(
		<ProgressSlider
			pct={50}
			valueText="50%, Two"
			word={500}
			total={1000}
			chapterStarts={chapters}
			onJump={onJump}
		/>,
	);
	const slider = view.container.querySelector<HTMLElement>("[role=slider]");
	if (!slider) throw new Error("no slider");
	return slider;
};

describe("ProgressSlider (LESE-255)", () => {
	it("speaks its value with the chapter", async () => {
		const slider = await mount(vi.fn());
		expect(slider.getAttribute("aria-valuetext")).toBe("50%, Two");
		expect(slider.getAttribute("aria-valuenow")).toBe("50");
	});

	it("reached by Tab, takes its keys and keeps them from the page shortcuts; ignores modified keys", async () => {
		const onJump = vi.fn();
		const slider = await mount(onJump);
		press(document.body, "Tab");
		act(() => slider.focus());
		const arrow = press(slider, "ArrowRight");
		expect(onJump).toHaveBeenCalledWith(510);
		expect(arrow.defaultPrevented).toBe(true);
		const modified = press(slider, "ArrowRight", { ctrlKey: true });
		expect(onJump).toHaveBeenCalledOnce();
		expect(modified.defaultPrevented).toBe(false);
	});

	it("focused by a tap, leaves a page turner's arrow to turn the page", async () => {
		const onJump = vi.fn();
		const slider = await mount(onJump);
		act(() => {
			slider.dispatchEvent(new Event("pointerdown", { bubbles: true }));
			slider.focus();
		});
		const arrow = press(slider, "ArrowDown");
		expect(onJump).not.toHaveBeenCalled();
		expect(arrow.defaultPrevented).toBe(false);
	});
});
