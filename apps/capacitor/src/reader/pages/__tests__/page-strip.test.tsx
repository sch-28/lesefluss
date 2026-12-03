import { pngHeader } from "@lesefluss/book-import/test-fixtures/build-cbz";
import { act } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { render } from "@/test/render";
import type { PageRenderer, PageSize } from "../page-renderer";
import { createPageZoom } from "../page-zoom-store";
import { streamRenderer } from "../stream-pages";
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
				zoom={createPageZoom()}
				onFit={() => {}}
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
				zoom={createPageZoom()}
				onFit={() => {}}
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

describe("a streamed comic in the strip (LESE-331)", () => {
	const settle = async () => {
		for (let i = 0; i < 15; i++)
			await act(async () => {
				await new Promise((r) => setTimeout(r, 20));
			});
	};
	/** 200 pages 400 px wide of three heights, so an estimate from the opening page is off. */
	const mountStreamed = async (start: number) => {
		const readPage = vi.fn(async (index: number) => pngHeader(400, 600 + (index % 3) * 300));
		const renderer = streamRenderer({ count: 200, readPage }, 200);
		let strip: StripHandle | null = null;
		await render(
			<PageStrip
				renderer={renderer}
				startPage={start}
				isEink={false}
				onMount={(handle) => {
					strip = handle;
					// As the layout view does: the reader's place goes on top when the strip mounts.
					handle.scrollTo(handle.yOf({ page: start, fraction: 0 }));
					return () => {};
				}}
				onMiddleTap={() => {}}
				onStep={() => {}}
				zoom={createPageZoom()}
				onFit={() => {}}
			/>,
		);
		await settle();
		const requested = () => new Set(readPage.mock.calls.map(([index]) => index));
		return { handle: strip as unknown as StripHandle, requested };
	};

	it("C9y: requests only the pages near the screen, not every page", async () => {
		const { requested } = await mountStreamed(50);
		const pages = [...requested()];
		expect(pages).toContain(50);
		expect(pages.length).toBeLessThan(15);
		expect(pages.every((index) => index >= 44 && index <= 58)).toBe(true);
	});

	it("C9y: a jump far into the comic requests the pages there, and their sizes landing keep the place at the top", async () => {
		const { handle, requested } = await mountStreamed(50);
		const place = { page: 120, fraction: 0.25 };
		await act(async () => {
			handle.scrollTo(handle.yOf(place));
			handle.viewport.dispatchEvent(new Event("scroll"));
		});
		await settle();
		const pages = [...requested()];
		expect(pages).toContain(120);
		expect(pages.filter((index) => index > 60 && index < 110)).toEqual([]);
		expect(pages.length).toBeLessThan(30);
		expect(handle.placeAtTop()).toEqual(place);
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
				zoom={createPageZoom()}
				onFit={() => {}}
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
				zoom={createPageZoom()}
				onFit={() => {}}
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

describe("the scroll strip zoomed", () => {
	it("lays the pages out wider at the zoom, opens and closes at fit, and calls onFit only on the way back to fit", async () => {
		const { renderer, land } = rendererOf([1000, 1000, 1000], 0);
		const zoom = createPageZoom();
		zoom.zoomTo(3);
		const onFit = vi.fn();
		let strip: StripHandle | null = null;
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
				zoom={zoom}
				onFit={onFit}
			/>,
		);
		await land();
		const handle = strip as unknown as StripHandle;
		const pages = () => handle.viewport.firstElementChild as HTMLElement;
		expect(zoom.get().zoom, "a strip opens at fit").toBe(1);
		expect(pages().style.width).toBe("400px");
		expect(handle.viewport.style.overflowX).toBe("hidden");

		await act(async () => zoom.zoomTo(2, { x: 200, y: 400 }));
		expect(pages().style.width).toBe("800px");
		expect(pages().style.height).toBe("6000px");
		expect(handle.viewport.style.overflowX).toBe("auto");
		expect(handle.viewport.scrollLeft).toBe(200);
		expect(handle.viewport.scrollTop, "the point under the fingers stays there").toBe(400);
		expect(handle.isOwnScroll(), "the zoom's scroll is the strip's own").toBe(true);
		expect(onFit).not.toHaveBeenCalled();

		await act(async () => zoom.reset());
		expect(pages().style.width).toBe("400px");
		expect(onFit).toHaveBeenCalledTimes(1);

		await act(async () => zoom.zoomTo(2));
		view.unmount();
		expect(zoom.get().zoom, "and closes at fit").toBe(1);
	});
	it("two fingers: at fit a move without spreading moves nothing, a spread zooms, and every move of the pair is held from the browser", async () => {
		const { renderer, land } = rendererOf([1000, 1000, 1000], 0);
		const zoom = createPageZoom();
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
				zoom={zoom}
				onFit={() => {}}
			/>,
		);
		await land();
		const viewport = (strip as unknown as StripHandle).viewport;
		viewport.scrollTop = 300;
		const touch = (type: string, fingers: [number, number][]) => {
			const event = new Event(type, { bubbles: true, cancelable: true });
			const touches = fingers.map(([x, y]) => ({ clientX: x, clientY: y }));
			Object.defineProperty(event, "touches", { value: touches });
			Object.defineProperty(event, "changedTouches", { value: touches });
			act(() => void viewport.dispatchEvent(event));
			return event;
		};
		touch("touchstart", [
			[100, 400],
			[300, 400],
		]);
		const slid = touch("touchmove", [
			[100, 300],
			[300, 300],
		]);
		expect(slid.defaultPrevented, "the browser does not scroll it either").toBe(true);
		expect(zoom.get().zoom).toBe(1);
		expect(viewport.scrollTop, "no scroll that no re-aim would follow").toBe(300);

		const spread = touch("touchmove", [
			[0, 300],
			[400, 300],
		]);
		expect(spread.defaultPrevented).toBe(true);
		expect(zoom.get().zoom).toBe(2);
		touch("touchend", []);
		expect(touch("touchmove", [[200, 200]]).defaultPrevented, "one finger scrolls").toBe(false);
	});

	it("C10f: a second finger put down after a one-finger scroll began is left to the browser, and the next pinch zooms (LESE-331)", async () => {
		const { renderer, land } = rendererOf([1000, 1000, 1000], 0);
		const zoom = createPageZoom();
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
				zoom={zoom}
				onFit={() => {}}
			/>,
		);
		await land();
		const viewport = (strip as unknown as StripHandle).viewport;
		viewport.scrollTop = 300;
		const touch = (
			type: string,
			fingers: [number, number][],
			cancelable = true,
			added = fingers.length,
		) => {
			const event = new Event(type, { bubbles: true, cancelable });
			const touches = fingers.map(([x, y]) => ({ clientX: x, clientY: y }));
			Object.defineProperty(event, "touches", { value: touches });
			Object.defineProperty(event, "changedTouches", { value: touches.slice(-added) });
			act(() => void viewport.dispatchEvent(event));
			return event;
		};
		touch("touchstart", [[100, 400]]);
		viewport.scrollTop = 320;
		touch("touchmove", [[100, 380]], false);
		touch(
			"touchstart",
			[
				[100, 380],
				[300, 380],
			],
			true,
			1,
		);
		touch(
			"touchmove",
			[
				[0, 380],
				[400, 380],
			],
			false,
		);
		touch(
			"touchmove",
			[
				[-100, 380],
				[500, 380],
			],
			false,
		);
		expect(zoom.get().zoom, "the scroll's moves zoom nothing").toBe(1);
		touch("touchend", []);

		touch("touchstart", [
			[100, 400],
			[300, 400],
		]);
		const spread = touch("touchmove", [
			[0, 400],
			[400, 400],
		]);
		expect(spread.defaultPrevented).toBe(true);
		expect(zoom.get().zoom, "the strip is not stuck: a new pinch zooms").toBe(2);
	});

	it("C10f: a first finger that slides a little before the second lands, scrolling nothing, still pinches (LESE-331)", async () => {
		const { renderer, land } = rendererOf([1000, 1000, 1000], 0);
		const zoom = createPageZoom();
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
				zoom={zoom}
				onFit={() => {}}
			/>,
		);
		await land();
		const viewport = (strip as unknown as StripHandle).viewport;
		viewport.scrollTop = 300;
		const touch = (type: string, fingers: [number, number][], added = fingers.length) => {
			const event = new Event(type, { bubbles: true, cancelable: true });
			const touches = fingers.map(([x, y]) => ({ clientX: x, clientY: y }));
			Object.defineProperty(event, "touches", { value: touches });
			Object.defineProperty(event, "changedTouches", { value: touches.slice(-added) });
			act(() => void viewport.dispatchEvent(event));
		};
		touch("touchstart", [[100, 400]]);
		touch("touchmove", [[103, 398]]);
		touch(
			"touchstart",
			[
				[103, 398],
				[303, 398],
			],
			1,
		);
		touch("touchmove", [
			[0, 400],
			[400, 400],
		]);
		expect(zoom.get().zoom).toBe(2);
	});

	it("C10f: after a pinch that panned, lifting one finger and putting it down again pinches again (LESE-335)", async () => {
		const { renderer, land } = rendererOf([1000, 1000, 1000], 0);
		const zoom = createPageZoom();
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
				zoom={zoom}
				onFit={() => {}}
			/>,
		);
		await land();
		const viewport = (strip as unknown as StripHandle).viewport;
		viewport.scrollTop = 300;
		const touch = (type: string, fingers: [number, number][], changed = fingers.length) => {
			const event = new Event(type, { bubbles: true, cancelable: true });
			const touches = fingers.map(([x, y]) => ({ clientX: x, clientY: y }));
			Object.defineProperty(event, "touches", { value: touches });
			Object.defineProperty(event, "changedTouches", { value: touches.slice(-changed) });
			act(() => void viewport.dispatchEvent(event));
		};
		touch("touchstart", [
			[100, 400],
			[300, 400],
		]);
		touch("touchmove", [
			[0, 400],
			[400, 400],
		]);
		expect(zoom.get().zoom).toBe(2);
		viewport.scrollTop = 700;
		touch("touchend", [[0, 400]], 1);
		touch("touchmove", [[0, 390]]);
		touch(
			"touchstart",
			[
				[0, 390],
				[200, 390],
			],
			1,
		);
		touch("touchmove", [
			[0, 390],
			[300, 390],
		]);
		expect(zoom.get().zoom, "the re-grip is a new pinch").toBe(3);
	});
});
