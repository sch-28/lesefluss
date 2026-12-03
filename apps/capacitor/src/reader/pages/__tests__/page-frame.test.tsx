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

const frame = (state: PageState) =>
	render(
		<PageFrame
			size={{ width: 300, height: 400 }}
			state={state}
			label="Page 3 of 9"
			isEink={false}
			onRetry={() => {}}
			onReadAsText={null}
		/>,
	);

const page = () => view?.container.querySelector<HTMLElement>('[data-testid="page-view-page"]');
const skeleton = () => view?.container.querySelector('[data-testid="page-skeleton"]');

describe("a page frame", () => {
	it("stands on the theme's surface until drawn, with a skeleton once the wait is long, never a white box", async () => {
		vi.useFakeTimers();
		view = await frame({ status: "pending" });
		expect(page()?.className).toContain("bg-muted");
		expect(page()?.className).not.toContain("bg-white");
		expect(skeleton(), "a quick draw shows nothing").toBeNull();
		await act(async () => {
			vi.advanceTimersByTime(SPINNER_DELAY_MS);
		});
		expect(skeleton()).not.toBeNull();
	});

	it("lies on white paper once drawn, for a page with transparent parts", async () => {
		const canvas = document.createElement("canvas");
		view = await frame({ status: "drawn", page: { element: canvas, scale: 1, release: () => {} } });
		expect(page()?.className).toContain("bg-white");
		expect(page()?.className).not.toContain("bg-muted");
		expect(skeleton()).toBeNull();
	});
});
