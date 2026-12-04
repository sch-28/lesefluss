import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "@/test/render";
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
