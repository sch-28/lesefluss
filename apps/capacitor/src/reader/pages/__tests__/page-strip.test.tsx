import { pngHeader } from "@lesefluss/book-import/test-fixtures/build-cbz";
import { act } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { render } from "@/test/render";
import type { PageRect } from "../page-content";
import type { PageRenderer, PageSize } from "../page-renderer";
import { createPageZoom } from "../page-zoom-store";
import type { PageState } from "../render-scheduler";
import { streamRenderer } from "../stream-pages";
import type { StripHandle } from "../strip-handle";
import { WHEEL_REST_MS } from "../use-laid-zoom";

vi.mock("../use-box", () => ({ useBox: () => ({ width: 400, height: 800 }) }));
let scheduler: { state: () => PageState; retry: () => void } | null = null;
vi.mock("../use-strip-draw", () => ({ useStripScheduler: () => scheduler }));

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
	scheduler = null;
	vi.unstubAllGlobals();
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

	it("shows each page not drawn yet with its spinner at once, on the reader's background, so a fling never shows a bare screen (LESE-349)", async () => {
		await mount([1200, 1200, 1200, 1200], 0);
		const pages = [...document.querySelectorAll<HTMLElement>('[data-testid="page-view-page"]')];
		expect(pages.length).toBeGreaterThan(0);
		for (const page of pages) {
			expect(page.dataset.status).toBe("pending");
			expect(page.className).not.toMatch(/\bbg-/);
			expect(page.querySelector('[data-testid="page-loading"]')?.className).toContain("absolute");
		}
	});

	it("with Crop margins marks each break between pages without moving any page (LESE-284 d-2)", async () => {
		const tallies: { breaks: number; tops: string[]; width: string }[] = [];
		for (const isCropped of [false, true]) {
			const { renderer, land } = rendererOf([1000, 1000, 1000], 0);
			const view = await render(
				<PageStrip
					renderer={renderer}
					startPage={0}
					isEink={false}
					onMount={() => () => {}}
					onMiddleTap={() => {}}
					onStep={() => {}}
					zoom={createPageZoom()}
					onFit={() => {}}
					isCropped={isCropped}
				/>,
			);
			await land();
			const pages = [
				...view.container.querySelectorAll<HTMLElement>('[data-testid="page-view-page"]'),
			];
			tallies.push({
				breaks: view.container.querySelectorAll("[data-page-break]").length,
				tops: pages.map((page) => (page.parentElement as HTMLElement).style.top),
				width: (pages[0].parentElement?.parentElement as HTMLElement).style.width,
			});
			view.unmount();
		}
		expect(tallies[1].tops.length).toBeGreaterThan(1);
		expect(tallies[0].breaks).toBe(0);
		expect(tallies[1].breaks).toBe(tallies[1].tops.length - 1);
		// The breaks are overlays: a page moves only by the gutter's narrower width.
		const narrower = 368 / 400;
		expect(tallies[1].tops).toEqual(
			tallies[0].tops.map((top) => `${Number.parseFloat(top) * narrower}px`),
		);
	});

	it("with Crop margins keeps 16 px clear each side, where the page's own paper edge is gone (LESE-416.5, M13)", async () => {
		const widths: string[] = [];
		for (const isCropped of [false, true]) {
			const { renderer, land } = rendererOf([1000, 1000], 0);
			const view = await render(
				<PageStrip
					renderer={renderer}
					startPage={0}
					isEink={false}
					onMount={() => () => {}}
					onMiddleTap={() => {}}
					onStep={() => {}}
					zoom={createPageZoom()}
					onFit={() => {}}
					isCropped={isCropped}
				/>,
			);
			await land();
			const page = view.container.querySelector<HTMLElement>('[data-testid="page-view-page"]');
			widths.push((page?.parentElement?.parentElement as HTMLElement).style.width);
			view.unmount();
		}
		expect(widths).toEqual(["400px", "368px"]);
	});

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
	const mountStreamed = async (
		start: number,
		heightOf = (index: number) => 600 + (index % 3) * 300,
	) => {
		const readPage = vi.fn(async (index: number) => pngHeader(400, heightOf(index)));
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

	it("stands a page not loaded yet at the loaded pages' usual height, not a wide cover's, so a fling passes as many pages as when they are loaded (LESE-393)", async () => {
		const { handle, requested } = await mountStreamed(0, (index) => (index === 0 ? 200 : 1000));
		expect(requested().size).toBeLessThan(15);
		expect(handle.pagesMaxTop() + 800).toBe(200 + 199 * 1000);
		const flung = handle.yOf({ page: 0, fraction: 0 }) + 20 * 1000;
		await act(async () => {
			handle.viewport.scrollTop = flung;
			handle.viewport.dispatchEvent(new Event("scroll"));
		});
		expect(handle.placeAtTop().page, "20 page heights down is 20 pages on").toBe(20);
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
	it("lays the pages out narrower below fit and re-aims nothing on the way back up to fit (LESE-358)", async () => {
		const { renderer, land } = rendererOf([1000, 1000, 1000], 0);
		const zoom = createPageZoom();
		const onFit = vi.fn();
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
				onFit={onFit}
			/>,
		);
		await land();
		const handle = strip as unknown as StripHandle;
		const pages = () => handle.viewport.firstElementChild as HTMLElement;

		await act(async () => zoom.zoomTo(0.75));
		expect(pages().style.width).toBe("300px");
		expect(pages().style.height).toBe("2250px");
		await act(async () => zoom.zoomTo(0.5));
		expect(pages().style.width).toBe("200px");
		await act(async () => zoom.zoomTo(1));
		expect(pages().style.width).toBe("400px");
		expect(
			onFit,
			"below fit nothing was panned aside, so the place is kept as it is",
		).not.toHaveBeenCalled();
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
			const touches = fingers.map(([x, y], identifier) => ({ identifier, clientX: x, clientY: y }));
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
			const touches = fingers.map(([x, y], identifier) => ({ identifier, clientX: x, clientY: y }));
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
			const touches = fingers.map(([x, y], identifier) => ({ identifier, clientX: x, clientY: y }));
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
			const touches = fingers.map(([x, y], identifier) => ({ identifier, clientX: x, clientY: y }));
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

	/** A strip of three pages, 400 px wide at fit, and how it shows a zoom. */
	async function zoomableStrip() {
		const { renderer, land } = rendererOf([1000, 1000, 1000], 0);
		const zoom = createPageZoom();
		const onFit = vi.fn();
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
				onFit={onFit}
			/>,
		);
		await land();
		const viewport = (strip as unknown as StripHandle).viewport;
		const pages = viewport.firstElementChild as HTMLElement;
		const touch = (type: string, fingers: [number, number][]) => {
			const event = new Event(type, { bubbles: true, cancelable: true });
			const touches = fingers.map(([x, y], identifier) => ({ identifier, clientX: x, clientY: y }));
			Object.defineProperty(event, "touches", { value: touches });
			Object.defineProperty(event, "changedTouches", { value: touches });
			act(() => void viewport.dispatchEvent(event));
		};
		/** Where the strip shows the page point now under `y`, as a fraction of all its pages. */
		const shown = () => {
			const moved = /translate\(.+px, (.+)px\) scale\((.+)\)/.exec(pages.style.transform);
			const top = -viewport.scrollTop + (moved ? Number(moved[1]) : 0);
			return {
				top,
				height: (moved ? Number(moved[2]) : 1) * Number.parseFloat(pages.style.height),
			};
		};
		const pointUnder = (y: number) => (y - shown().top) / shown().height;
		const shownAt = (fraction: number) => shown().top + fraction * shown().height;
		return { zoom, onFit, viewport, pages, touch, pointUnder, shownAt };
	}

	it("a pinch only scales the laid-out pages until its fingers lift, then lays them out at its zoom with the point under the fingers kept (LESE-344)", async () => {
		const { zoom, onFit, viewport, pages, touch, pointUnder, shownAt } = await zoomableStrip();
		viewport.scrollTop = 300;

		touch("touchstart", [
			[100, 400],
			[300, 400],
		]);
		touch("touchmove", [
			[0, 400],
			[400, 400],
		]);
		expect(zoom.get().zoom).toBe(2);
		expect(pages.style.width, "no layout while the fingers are down").toBe("400px");
		expect(pages.style.transform).toContain("scale(2)");
		const zoomedIn = pointUnder(400);
		touch("touchend", []);
		expect(pages.style.width).toBe("800px");
		expect(pages.style.transform, "laid out, the scale is gone").toBe("");
		expect(Math.abs(shownAt(zoomedIn) - 400)).toBeLessThanOrEqual(2);

		// The logged pinch (device 9): back to fit with the fingers drifting down, then lifted.
		touch("touchstart", [
			[100, 400],
			[300, 400],
		]);
		touch("touchmove", [
			[120, 450],
			[280, 450],
		]);
		touch("touchmove", [
			[150, 500],
			[250, 500],
		]);
		expect(zoom.get().zoom).toBe(1);
		expect(pages.style.width).toBe("800px");
		const backAtFit = pointUnder(500);
		touch("touchend", []);
		expect(pages.style.width).toBe("400px");
		expect(pages.style.transform).toBe("");
		expect(
			Math.abs(shownAt(backAtFit) - 500),
			"the point under the fingers stays",
		).toBeLessThanOrEqual(2);
		expect(onFit, "a pinch back to fit re-aims nothing").not.toHaveBeenCalled();
		const top = viewport.scrollTop;
		await act(async () => new Promise((r) => setTimeout(r, 300)));
		expect(viewport.scrollTop, "and nothing moves after").toBe(top);
	});

	it("a pinch whose end never reached the strip lays out at the next touch (LESE-344)", async () => {
		const { zoom, pages, touch } = await zoomableStrip();
		touch("touchstart", [
			[100, 400],
			[300, 400],
		]);
		touch("touchmove", [
			[0, 400],
			[400, 400],
		]);
		expect(pages.style.width).toBe("400px");
		touch("touchstart", [[200, 300]]);
		expect(zoom.get().zoom).toBe(2);
		expect(pages.style.width).toBe("800px");
		expect(pages.style.transform).toBe("");
	});

	it("no touch starts on a page, so a page swapped out mid-pinch takes the gesture with it no more (LESE-345, LESE-347)", async () => {
		const { zoom, viewport, pages } = await zoomableStrip();
		expect(pages.style.pointerEvents, "every touch targets the strip itself").toBe("none");
		const canvas = document.createElement("canvas");
		pages.querySelector("[data-testid='page-view-page']")?.firstElementChild?.append(canvas);
		const touch = (type: string, fingers: [number, number, number][], changed = fingers.length) => {
			const event = new Event(type, { bubbles: true, cancelable: true });
			const touches = fingers.map(([identifier, x, y]) => ({ identifier, clientX: x, clientY: y }));
			Object.defineProperty(event, "touches", { value: touches });
			Object.defineProperty(event, "changedTouches", { value: touches.slice(-changed) });
			act(() => void viewport.dispatchEvent(event));
			return event;
		};
		touch("touchstart", [[7, 100, 400]]);
		touch(
			"touchstart",
			[
				[7, 100, 400],
				[9, 300, 400],
			],
			1,
		);
		touch("touchmove", [
			[7, 50, 400],
			[9, 350, 400],
		]);
		expect(zoom.get().zoom).toBe(1.5);

		canvas.remove();
		const moved = touch("touchmove", [
			[7, 0, 400],
			[9, 400, 400],
		]);
		expect(zoom.get().zoom, "the moves after the swap still zoom").toBe(2);
		expect(moved.defaultPrevented).toBe(true);
		expect(pages.style.width, "still only scaled").toBe("400px");

		touch(
			"touchstart",
			[
				[4, 200, 100],
				[7, 0, 400],
				[9, 400, 400],
			],
			1,
		);
		touch("touchmove", [
			[4, 200, 700],
			[7, 0, 400],
			[9, 400, 400],
		]);
		expect(zoom.get().zoom, "a third finger listed first does not take over the pinch").toBe(2);
		touch(
			"touchend",
			[
				[4, 200, 700],
				[9, 400, 400],
			],
			1,
		);
		expect(pages.style.width, "two fingers still down go on pinching").toBe("400px");
		touch("touchend", [], 2);
		expect(pages.style.width, "the lift lays out").toBe("800px");
		expect(pages.style.transform).toBe("");
		expect(viewport.style.overflowX).toBe("auto");
	});

	it("replays the device 9 stall: two fingers down, the page canvas removed 67 ms in, the moves after it still zoom (LESE-345, LESE-347)", async () => {
		// Event order and times from lese-evidence/device9/touchlog-1.txt at 6346 ms (touchstart, touchstart,
		// touchmove, RM 1, lostpointercapture with a detached target, then no event reached the strip).
		// The log has no coordinates, so the fingers spread evenly.
		const trace: [number, "start" | "move" | "remove" | "end", number][] = [
			[0, "start", 1],
			[8, "start", 2],
			[24, "move", 2],
			[67, "remove", 2],
			[77, "move", 2],
			[85, "move", 2],
			[93, "move", 2],
			[101, "end", 1],
			[109, "end", 0],
		];
		const { zoom, pages, viewport } = await zoomableStrip();
		const canvas = document.createElement("canvas");
		pages.querySelector("[data-testid='page-view-page']")?.firstElementChild?.append(canvas);
		let spread = 100;
		const zooms: number[] = [];
		let last = 0;
		for (const [at, step, fingers] of trace) {
			await act(async () => new Promise((r) => setTimeout(r, at - last)));
			last = at;
			if (step === "remove") {
				canvas.remove();
				continue;
			}
			if (step === "move") spread += 50;
			const touches = [200 - spread, 200 + spread]
				.slice(0, fingers)
				.map((x, identifier) => ({ identifier, clientX: x, clientY: 400 }));
			const event = new Event(`touch${step}`, { bubbles: true, cancelable: true });
			Object.defineProperty(event, "touches", { value: touches });
			Object.defineProperty(event, "changedTouches", {
				value: step === "end" ? [{ identifier: fingers }] : touches.slice(-1),
			});
			act(() => void viewport.dispatchEvent(event));
			if (step === "move") zooms.push(zoom.get().zoom);
		}
		expect(zooms, "every move after the removal still zooms").toEqual([1.5, 2, 2.5, 3]);
		expect(pages.style.width, "the lift lays out").toBe("1200px");
		expect(pages.style.transform).toBe("");
	});

	it("a double tap back to fit keeps the tapped point under the finger and re-aims nothing (LESE-345)", async () => {
		const { zoom, onFit, viewport, pages, pointUnder, shownAt } = await zoomableStrip();
		const tap = (x: number, y: number) =>
			act(() => {
				for (const type of ["pointerdown", "pointerup"])
					viewport.dispatchEvent(
						new PointerEvent(type, { bubbles: true, isPrimary: true, clientX: x, clientY: y }),
					);
			});
		tap(200, 300);
		tap(200, 300);
		expect(zoom.get().zoom).toBe(2);
		expect(pages.style.width).toBe("800px");
		viewport.scrollTop += 900;
		act(() => void viewport.dispatchEvent(new Event("scroll")));

		const tapped = pointUnder(500);
		tap(200, 500);
		tap(200, 500);
		expect(zoom.get().zoom).toBe(1);
		expect(pages.style.width).toBe("400px");
		expect(pages.style.transform).toBe("");
		expect(Math.abs(shownAt(tapped) - 500), "the tapped point stays").toBeLessThanOrEqual(2);
		expect(onFit, "a double tap back to fit re-aims nothing").not.toHaveBeenCalled();
	});

	it("Ctrl + wheel only scales the laid-out pages until it rests, then lays them out with the point under the pointer kept, at fit too (LESE-344)", async () => {
		const { zoom, onFit, viewport, pages, pointUnder, shownAt } = await zoomableStrip();
		viewport.scrollTop = 300;
		const wheel = (deltaY: number) =>
			act(() => {
				const event = new Event("wheel", { cancelable: true });
				Object.assign(event, { ctrlKey: true, deltaY, clientX: 200, clientY: 450 });
				viewport.dispatchEvent(event);
			});
		const rest = () => act(async () => new Promise((r) => setTimeout(r, WHEEL_REST_MS + 20)));

		wheel(-200);
		expect(zoom.get().zoom).toBeGreaterThan(1);
		expect(pages.style.width, "no layout while the wheel turns").toBe("400px");
		const zoomedIn = pointUnder(450);
		await rest();
		expect(Number.parseFloat(pages.style.width)).toBeGreaterThan(400);
		expect(pages.style.transform).toBe("");
		expect(Math.abs(shownAt(zoomedIn) - 450)).toBeLessThanOrEqual(2);

		wheel(800);
		expect(zoom.get().zoom).toBe(1);
		const backAtFit = pointUnder(450);
		await rest();
		expect(pages.style.width).toBe("400px");
		expect(Math.abs(shownAt(backAtFit) - 450)).toBeLessThanOrEqual(2);
		expect(onFit, "a wheel back to fit re-aims nothing").not.toHaveBeenCalled();
	});

	it("draws the sharp tiles of the zoomed part only once the fingers lift, again once a scroll ends, and none at fit (LESE-347, LESE-281)", async () => {
		vi.stubGlobal("devicePixelRatio", 2);
		const { renderer, land } = rendererOf([1000, 1000, 1000], 0);
		const drawArea = vi.fn(async () => null);
		const zoom = createPageZoom();
		let strip: StripHandle | null = null;
		await render(
			<PageStrip
				renderer={{ ...renderer, drawArea }}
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
		const pages = viewport.firstElementChild as HTMLElement;
		Object.defineProperty(viewport, "clientWidth", { get: () => 400 });
		Object.defineProperty(pages, "offsetWidth", {
			get: () => Number.parseFloat(pages.style.width),
		});
		const touch = (type: string, fingers: [number, number][]) => {
			const event = new Event(type, { bubbles: true, cancelable: true });
			const touches = fingers.map(([x, y], identifier) => ({ identifier, clientX: x, clientY: y }));
			Object.defineProperty(event, "touches", { value: touches });
			Object.defineProperty(event, "changedTouches", { value: touches });
			act(() => void viewport.dispatchEvent(event));
		};
		expect(viewport.className).not.toContain("scroll-axis-lock");
		touch("touchstart", [
			[150, 400],
			[250, 400],
		]);
		touch("touchmove", [
			[50, 400],
			[350, 400],
		]);
		expect(zoom.get().zoom).toBe(3);
		expect(drawArea, "nothing drawn sharper while the pinch runs").not.toHaveBeenCalled();
		touch("touchend", []);
		expect(
			drawArea,
			"the tiles start as the fingers lift, two at once, with no wait",
		).toHaveBeenCalledTimes(2);
		for (const call of drawArea.mock.calls as unknown as [number, number, PageRect][]) {
			const [index, scale, area] = call;
			expect(index).toBe(0);
			expect(scale).toBeGreaterThan(2);
			expect(area.width * area.height, "a tile of the part in view").toBeLessThan(0.5);
		}
		expect(viewport.className, "zoomed, a diagonal drag pans both ways (LESE-346)").toContain(
			"[scroll-axis-lock:none]",
		);

		viewport.scrollTop += 1500;
		await act(async () => {
			viewport.dispatchEvent(new Event("scroll"));
			viewport.dispatchEvent(new Event("scrollend"));
			await new Promise((r) => setTimeout(r, 150));
		});
		const after = drawArea.mock.calls.slice(2) as unknown as [number][];
		expect(new Set(after.map(([page]) => page)), "tiles of the two pages now in view").toEqual(
			new Set([0, 1]),
		);
		act(() => zoom.reset());
		expect(viewport.className).not.toContain("scroll-axis-lock");
	});
});

describe("a page in the strip that fails to draw (LESE-354)", () => {
	const mount = (onReadAsText?: () => void) => {
		scheduler = { state: () => ({ status: "failed", reason: "page" }), retry: () => {} };
		return render(
			<PageStrip
				renderer={rendererOf([1200, 1200], 0).renderer}
				startPage={0}
				isEink={false}
				onMount={() => () => {}}
				onMiddleTap={() => {}}
				onStep={() => {}}
				zoom={createPageZoom()}
				onFit={() => {}}
				onReadAsText={onReadAsText}
			/>,
		);
	};
	const readAsText = () =>
		[...document.querySelectorAll("button")].filter((b) => b.textContent === "Read as text");

	it("offers Read as text for a text PDF, as the page view does", async () => {
		const onReadAsText = vi.fn();
		await mount(onReadAsText);
		const buttons = readAsText();
		expect(buttons.length).toBeGreaterThan(0);
		await act(async () => buttons[0]?.click());
		expect(onReadAsText).toHaveBeenCalledTimes(1);
	});

	it("offers no Read as text for a book without text", async () => {
		await mount();
		expect(readAsText()).toEqual([]);
	});
});
