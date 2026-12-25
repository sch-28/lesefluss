import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "@/test/render";
import { CROP_CLIP, CropBox, isShownAt } from "../crop-box";
import { PageFrame } from "../page-frame";
import type { PageState } from "../render-scheduler";
import { SPINNER_DELAY_MS } from "../use-late";

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	vi.useRealTimers();
});

const frame = (state: PageState, spinsAtOnce = false) =>
	render(
		<PageFrame
			spinsAtOnce={spinsAtOnce}
			size={{ width: 300, height: 400 }}
			state={state}
			label="Page 3 of 9"
			isEink={false}
			onRetry={() => {}}
			onReadAsText={null}
		/>,
	);

const page = () => view?.container.querySelector<HTMLElement>('[data-testid="page-view-page"]');
const spinner = () => view?.container.querySelector('[data-testid="page-loading"]');

describe("a page frame", () => {
	it("shows the reader's own background until drawn, with a quiet spinner once the wait is long (LESE-342)", async () => {
		vi.useFakeTimers();
		view = await frame({ status: "pending" });
		expect(page()?.className).not.toMatch(/\bbg-/);
		expect(spinner(), "a quick draw shows nothing").toBeNull();
		await act(async () => {
			vi.advanceTimersByTime(SPINNER_DELAY_MS);
		});
		expect(spinner()).not.toBeNull();
		expect(
			spinner()?.querySelector("svg")?.getAttribute("aria-hidden"),
			"the page names itself",
		).toBe("true");
	});

	it("in the strip shows its spinner at once, still on the reader's own background (LESE-349)", async () => {
		view = await frame({ status: "pending" }, true);
		expect(spinner()).not.toBeNull();
		expect(page()?.className).not.toMatch(/\bbg-/);
	});

	it("lies on white paper once drawn, for a page with transparent parts", async () => {
		const canvas = document.createElement("canvas");
		view = await frame({ status: "drawn", page: { element: canvas, scale: 1, release: () => {} } });
		expect(page()?.className).toContain("bg-white");
		expect(spinner()).toBeNull();
	});
});

describe("CropBox (LESE-284)", () => {
	it("lays the overlay on the whole page when its border is trimmed, clipped to the part shown", async () => {
		view = await render(
			<CropBox crop={{ x: 0.1, y: 0.2, width: 0.8, height: 0.5 }}>
				<div data-testid="overlay" />
			</CropBox>,
		);
		const clip = view.container.querySelector<HTMLElement>(`[${CROP_CLIP}]`);
		expect(clip?.className).toContain("overflow-hidden");
		const whole = view.container.querySelector('[data-testid="overlay"]')?.parentElement;
		expect(whole?.style.left).toBe("-12.5%");
		expect(whole?.style.top).toBe("-40%");
		expect(whole?.style.width).toBe("125%");
		expect(whole?.style.height).toBe("200%");
	});

	it("adds nothing around an untrimmed page", async () => {
		view = await render(
			<CropBox crop={null}>
				<div data-testid="overlay" />
			</CropBox>,
		);
		expect(view.container.querySelector(`[${CROP_CLIP}]`)).toBeNull();
	});
});

describe("isShownAt (LESE-284)", () => {
	it("refuses a point on a trimmed page's layer past the part shown", () => {
		const clip = document.createElement("div");
		clip.setAttribute(CROP_CLIP, "");
		const surface = document.createElement("div");
		clip.appendChild(surface);
		clip.getBoundingClientRect = () => new DOMRect(0, 0, 100, 100);
		expect(isShownAt(surface, { x: 50, y: 50 })).toBe(true);
		expect(isShownAt(surface, { x: 50, y: 120 })).toBe(false);
		expect(isShownAt(document.createElement("div"), { x: 50, y: 120 })).toBe(true);
	});
});
