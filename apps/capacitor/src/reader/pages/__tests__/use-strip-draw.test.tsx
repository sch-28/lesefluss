import { afterEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "@/test/render";
import type { PageRenderer, PageSize } from "../page-renderer";
import type { StripRange } from "../use-strip-range";

const show = vi.fn();
vi.mock("../render-scheduler", async (actual) => ({
	...(await actual<typeof import("../render-scheduler")>()),
	createRenderScheduler: () => ({ show, close: () => {} }),
}));
const { useStripScheduler } = await import("../use-strip-draw");

const renderer = { pageCount: 20 } as PageRenderer;

function Strip(props: { range: StripRange; zoom: number }) {
	useStripScheduler(renderer, props.range, 400, props.zoom);
	return null;
}

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	show.mockReset();
});

const lastShow = () => {
	const [middle, scaleFor, radius] = show.mock.calls.at(-1) ?? [];
	return {
		middle,
		scale: (scaleFor as (size: PageSize) => number)({ width: 400, height: 200 }),
		radius,
	};
};

describe("the strip's drawing", () => {
	it("at fit keeps three pages either side, at the strip's width", async () => {
		view = await render(<Strip range={{ first: 4, middle: 5, last: 6 }} zoom={1} />);
		expect(lastShow()).toEqual({ middle: 5, scale: 1, radius: 3 });
	});

	it("zoomed draws sharper and keeps every page on screen and one more either side", async () => {
		const range = { first: 2, middle: 5, last: 6 };
		view = await render(<Strip range={range} zoom={2} />);
		expect(lastShow(), "short pages: every page on screen stays drawn").toEqual({
			middle: 5,
			scale: 2,
			radius: 4,
		});
		await view.rerender(<Strip range={{ first: 5, middle: 5, last: 5 }} zoom={2} />);
		expect(lastShow().radius, "one tall page").toBe(1);
	});
});
