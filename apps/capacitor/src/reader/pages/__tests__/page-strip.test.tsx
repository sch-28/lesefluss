import { act } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { render } from "@/test/render";
import type { PageRenderer, PageSize } from "../page-renderer";
import type { StripHandle } from "../strip-handle";

vi.mock("../use-box", () => ({ useBox: () => ({ width: 400, height: 800 }) }));
vi.mock("../use-strip-draw", () => ({ useStripScheduler: () => null }));

const { PageStrip } = await import("../page-strip");

const tops = new WeakMap<Element, number>();
/** As a browser lays it out: the strip's height is its content's, and scrollTop is clamped to it. */
beforeAll(() => {
	const scrollHeight = (el: Element) =>
		Math.max(
			800,
			...[...el.children].map(
				(child) => Number.parseFloat((child as HTMLElement).style.height) || 0,
			),
		);
	Object.defineProperties(HTMLElement.prototype, {
		clientHeight: { configurable: true, get: () => 800 },
		scrollHeight: {
			configurable: true,
			get(this: HTMLElement) {
				return scrollHeight(this);
			},
		},
		scrollTop: {
			configurable: true,
			get(this: HTMLElement) {
				return Math.min(tops.get(this) ?? 0, scrollHeight(this) - 800);
			},
			set(this: HTMLElement, top: number) {
				tops.set(this, Math.max(0, Math.min(top, scrollHeight(this) - 800)));
			},
		},
	});
});

/** Pages 400 px wide; only `start` is measured until `land` gives the rest their real heights. */
function rendererOf(heights: number[], start: number) {
	const sizes: (PageSize | null)[] = heights.map((height, i) =>
		i === start ? { width: 400, height } : null,
	);
	const pending: (() => void)[] = [];
	const renderer: PageRenderer = {
		pageCount: heights.length,
		size: (i) => sizes[i],
		measure: (i) =>
			new Promise((resolve) => {
				pending.push(() => {
					sizes[i] = { width: 400, height: heights[i] };
					resolve(sizes[i] as PageSize);
				});
			}),
		draw: () => new Promise(() => {}),
		close: async () => {},
	};
	const land = async () => {
		while (pending.length) {
			await act(async () => {
				pending.shift()?.();
				await new Promise((r) => setTimeout(r, 20));
			});
		}
	};
	return { renderer, land };
}

afterEach(() => {
	document.body.innerHTML = "";
});

describe("the scroll strip as pages' sizes land", () => {
	const mount = async (heights: number[], start: number) => {
		const { renderer, land } = rendererOf(heights, start);
		let strip: StripHandle | null = null;
		await render(
			<PageStrip
				renderer={renderer}
				startPage={start}
				isEink={false}
				onMount={(handle) => {
					strip = handle;
					return () => {};
				}}
				onMiddleTap={() => {}}
				onStep={() => {}}
			/>,
		);
		return { handle: strip as unknown as StripHandle, land };
	};

	it("C9y: keeps the place when the strip gets shorter than the top it was at, which the browser clamps first", async () => {
		const { handle, land } = await mount([500, 500, 3000, 500, 500], 2);
		handle.scrollTo(handle.yOf({ page: 3, fraction: 0 }));
		expect(handle.viewport.scrollTop).toBe(9000);
		await land();
		expect(handle.placeAtTop()).toEqual({ page: 3, fraction: 0 });
		expect(handle.viewport.scrollTop).toBe(4000);
	});

	it("C9y: keeps the place at the top when the real sizes of the pages above land, as its own scroll", async () => {
		const { renderer, land } = rendererOf([3000, 500, 1000, 2000], 2);
		let strip: StripHandle | null = null;
		const onMount = vi.fn((handle: StripHandle) => {
			strip = handle;
			return () => {};
		});
		await render(
			<PageStrip
				renderer={renderer}
				startPage={2}
				isEink={false}
				onMount={onMount}
				onMiddleTap={() => {}}
				onStep={() => {}}
			/>,
		);
		expect(onMount).toHaveBeenCalledTimes(1);
		const handle = strip as unknown as StripHandle;
		handle.scrollTo(handle.yOf({ page: 2, fraction: 0.5 }));
		expect(handle.viewport.scrollTop).toBe(2500);
		handle.clearOwn();
		await land();
		expect(handle.viewport.scrollTop).toBe(4000);
		expect(handle.placeAtTop()).toEqual({ page: 2, fraction: 0.5 });
		expect(handle.isOwnScroll()).toBe(true);
		expect(onMount).toHaveBeenCalledTimes(1);
	});
});

describe("the block after the strip's last page", () => {
	it("scrolls past the pages, while the place at the top stays where the pages end", async () => {
		const { renderer, land } = rendererOf([1000, 1000], 0);
		let strip: StripHandle | null = null;
		await render(
			<PageStrip
				renderer={renderer}
				startPage={0}
				isEink={false}
				onMount={(handle) => {
					strip = handle;
					return () => {};
				}}
				onMiddleTap={() => {}}
				onStep={() => {}}
				end={<div data-testid="strip-end" style={{ height: 3000 }} />}
			/>,
		);
		await land();
		const handle = strip as unknown as StripHandle;
		expect(handle.viewport.lastElementChild?.getAttribute("data-testid")).toBe("strip-end");
		expect(handle.maxTop()).toBe(2200);
		expect(handle.pagesMaxTop()).toBe(1200);
		expect(handle.scrollTo(2200), "the strip's own scroll stops where the pages end").toBe(1200);
		const atPagesEnd = handle.placeAtTop();
		handle.viewport.scrollTop = 2200;
		expect(handle.placeAtTop()).toEqual(atPagesEnd);
	});
});

describe("the pages on screen, for page comments", () => {
	it("names every page with a pixel on screen, not the one just below, and none once gone", async () => {
		const { renderer, land } = rendererOf([400, 400, 300, 1000, 500], 0);
		let strip: StripHandle | null = null;
		const onShownPages = vi.fn();
		const view = await render(
			<PageStrip
				renderer={renderer}
				startPage={0}
				isEink={false}
				onMount={(handle) => {
					strip = handle;
					return () => {};
				}}
				onMiddleTap={() => {}}
				onStep={() => {}}
				pins={{ pins: [], onOpen: () => {}, onPlace: null, rotation: 0, onShownPages }}
			/>,
		);
		await land();
		expect(onShownPages).toHaveBeenLastCalledWith([0, 1]);

		const handle = strip as unknown as StripHandle;
		await act(async () => {
			handle.viewport.scrollTop = 500;
			handle.viewport.dispatchEvent(new Event("scroll"));
		});
		expect(onShownPages).toHaveBeenLastCalledWith([1, 2, 3]);

		view.unmount();
		expect(onShownPages).toHaveBeenLastCalledWith([]);
	});
});
