import { afterEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "@/test/render";
import type { PageRenderer, PageSize } from "../page-renderer";
import type { StripRange } from "../use-strip-range";

const showPages = vi.fn();
vi.mock("../render-scheduler", async (actual) => ({
	...(await actual<typeof import("../render-scheduler")>()),
	createRenderScheduler: () => ({ showPages, close: () => {} }),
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
	showPages.mockReset();
});

const lastShow = () => {
	const [visible, around, scaleFor, maxDraws] = showPages.mock.calls.at(-1) ?? [];
	return {
		visible,
		around,
		scale: (scaleFor as (size: PageSize) => number)({ width: 400, height: 200 }),
		maxDraws,
	};
};

const at = (
	first: number,
	middle: number,
	last: number,
	more: Partial<StripRange> = {},
): StripRange => ({ first, middle, last, heading: 1, isMoving: false, ...more });

describe("the strip's drawing", () => {
	it("at fit draws the pages on screen at once, then five ahead and one behind, at the strip's width", async () => {
		view = await render(<Strip range={at(4, 5, 5)} zoom={1} />);
		expect(lastShow()).toEqual({
			visible: [5, 4],
			around: [6, 7, 8, 9, 3],
			scale: 1,
			maxDraws: undefined,
		});
	});

	it("zoomed draws sharper and keeps every page on screen and one more either side", async () => {
		view = await render(<Strip range={at(2, 5, 6)} zoom={2} />);
		expect(lastShow()).toMatchObject({ visible: [5, 6, 4, 3, 2], around: [7, 1], scale: 2 });
	});

	it("while the strip moves draws one page at a time, its middle first", async () => {
		view = await render(<Strip range={at(4, 5, 5, { isMoving: true })} zoom={1} />);
		expect(lastShow()).toMatchObject({ visible: [5], around: [4, 6, 7, 8, 9, 3], maxDraws: 1 });
		await view.rerender(<Strip range={at(4, 5, 5)} zoom={1} />);
		expect(lastShow()).toMatchObject({ visible: [5, 4], maxDraws: undefined });
	});
});
