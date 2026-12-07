// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_PARALLEL_DRAWS } from "../draw-lanes";
import type { DrawnPage, PageSize } from "../page-renderer";
import { createRenderScheduler, NEIGHBOUR_DELAY_MS } from "../render-scheduler";

type Draw = {
	index: number;
	scale: number;
	signal: AbortSignal;
	resolve: () => void;
	reject: () => void;
	page: DrawnPage & { released: boolean };
};

/**
 * `lateAbort`: a draw that finishes before it notices its abort, as a render can.
 * `sizeOf`: each page's size, measured only on request; without it every size is known up front.
 */
function fakeRenderer(
	pageCount = 50,
	{
		lateAbort = false,
		sizeOf,
		drawsAtOnce,
		sharpestAt,
		isShown = false,
	}: {
		lateAbort?: boolean;
		sizeOf?: (index: number) => PageSize;
		drawsAtOnce?: number;
		sharpestAt?: number;
		/** Each drawn element counts as on screen until the test takes it off. */
		isShown?: boolean;
	} = {},
) {
	const draws: Draw[] = [];
	const alive = new Set<Draw["page"]>();
	const measured = new Map<number, PageSize>();
	const renderer = {
		pageCount,
		drawsAtOnce,
		size: (index: number) => (sizeOf ? (measured.get(index) ?? null) : { width: 100, height: 100 }),
		measure: async (index: number) => {
			const size = sizeOf?.(index) ?? { width: 100, height: 100 };
			if (!(size.width > 0 && Number.isFinite(size.width))) throw new Error("PDF_PAGE_SIZE");
			measured.set(index, size);
			return size;
		},
		draw: (index: number, scale: number, signal: AbortSignal) =>
			new Promise<DrawnPage>((resolve, reject) => {
				const page = {
					element: { isConnected: isShown } as HTMLCanvasElement,
					scale,
					sharpestAt,
					released: false,
					release() {
						page.released = true;
						alive.delete(page);
					},
				};
				let isDone = false;
				if (!lateAbort)
					signal.addEventListener("abort", () => {
						isDone = true;
						reject(new DOMException("Aborted", "AbortError"));
					});
				draws.push({
					index,
					scale,
					signal,
					page,
					resolve: () => {
						if (isDone) return;
						isDone = true;
						alive.add(page);
						resolve(page);
					},
					reject: () => {
						isDone = true;
						reject(new Error("broken"));
					},
				});
			}),
	};
	return { renderer, draws, alive };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));
const at1 = () => 1;

beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }));
afterEach(() => vi.useRealTimers());

describe("the render scheduler", () => {
	it("draws the current page first and its neighbours only after a pause", async () => {
		const { renderer, draws } = fakeRenderer();
		const scheduler = createRenderScheduler(renderer, () => {});
		scheduler.show(10, at1);
		expect(draws.map((d) => d.index)).toEqual([10]);
		draws[0].resolve();
		await flush();
		expect(draws).toHaveLength(1);
		vi.advanceTimersByTime(NEIGHBOUR_DELAY_MS);
		expect(draws.map((d) => d.index)).toEqual([10, 11]);
		draws[1].resolve();
		await flush();
		expect(draws.map((d) => d.index)).toEqual([10, 11, 9]);
		expect(scheduler.state(10).status).toBe("drawn");
	});

	it("draws both pages of a spread before any neighbour, and frees what left the window", async () => {
		const { renderer, draws } = fakeRenderer();
		const scheduler = createRenderScheduler(renderer, () => {});
		scheduler.showPages([10, 11], [12, 9], at1);
		expect(draws.map((d) => d.index)).toEqual([10]);
		draws[0].resolve();
		await flush();
		expect(draws.map((d) => d.index)).toEqual([10, 11]);
		draws[1].resolve();
		await flush();
		expect(draws).toHaveLength(2);
		vi.advanceTimersByTime(NEIGHBOUR_DELAY_MS);
		expect(draws.map((d) => d.index)).toEqual([10, 11, 12]);
		draws[2].resolve();
		await flush();
		scheduler.showPages([12, 13], [], at1);
		expect(scheduler.state(12).status).toBe("drawn");
		expect(scheduler.state(10).status, "a page just left stays drawn for a turn back").toBe(
			"drawn",
		);
		scheduler.showPages([30], [], at1);
		expect(draws[0].page.released, "the oldest page that left is freed first").toBe(true);
		expect(draws[1].page.released).toBe(false);
		expect(draws[2].page.released).toBe(false);
	});

	it("a visible page waiting yields a running neighbour's draw", async () => {
		const { renderer, draws } = fakeRenderer();
		const scheduler = createRenderScheduler(renderer, () => {}, { delayMs: 0 });
		scheduler.show(10, at1);
		draws[0].resolve();
		await flush();
		expect(draws.at(-1)?.index).toBe(11);
		scheduler.showPages([10, 12], [11], at1);
		expect(draws.find((d) => d.index === 11)?.signal.aborted).toBe(true);
		await flush();
		expect(draws.at(-1)?.index).toBe(12);
	});

	it("draws one page at a time", async () => {
		const { renderer, draws } = fakeRenderer();
		const scheduler = createRenderScheduler(renderer, () => {}, { delayMs: 0 });
		scheduler.show(10, at1);
		await flush();
		expect(draws.filter((d) => !d.signal.aborted)).toHaveLength(1);
	});

	it("draws the visible pages at once, neighbours only once the front page is drawn, in the order asked (LESE-348)", async () => {
		const { renderer, draws } = fakeRenderer(50, { drawsAtOnce: 3 });
		const scheduler = createRenderScheduler(renderer, () => {});
		scheduler.showPages([10, 11], [12, 13, 14, 9], at1);
		vi.advanceTimersByTime(NEIGHBOUR_DELAY_MS);
		expect(draws.map((d) => d.index)).toEqual([10, 11]);
		draws[0].resolve();
		await flush();
		expect(draws.map((d) => d.index)).toEqual([10, 11, 12, 13]);
		draws[2].resolve();
		await flush();
		expect(draws.map((d) => d.index)).toEqual([10, 11, 12, 13, 14]);
	});

	it("draws the neighbour in the direction of travel first", async () => {
		const { renderer, draws } = fakeRenderer();
		const scheduler = createRenderScheduler(renderer, () => {}, { delayMs: 0 });
		const neighbourAfter = async (page: number) => {
			scheduler.show(page, at1);
			await flush();
			draws.find((d) => d.index === page && !d.signal.aborted)?.resolve();
			await flush();
			return draws.at(-1)?.index;
		};
		expect(await neighbourAfter(20)).toBe(21);
		expect(await neighbourAfter(10), "back").toBe(9);
		expect(await neighbourAfter(30), "forward again").toBe(31);
	});

	it("keeps travelling back while the front page stays, as on a zoom after a turn back (LESE-351)", async () => {
		const { renderer, draws } = fakeRenderer();
		const scheduler = createRenderScheduler(renderer, () => {}, { delayMs: 0 });
		const neighbourAfter = async (page: number, scale: number) => {
			scheduler.show(page, () => scale);
			await flush();
			for (const draw of draws.filter((d) => d.index === page && !d.signal.aborted)) draw.resolve();
			await flush();
			return draws.filter((d) => d.index !== page && !d.signal.aborted).at(-1)?.index;
		};
		expect(await neighbourAfter(20, 1)).toBe(21);
		expect(await neighbourAfter(10, 1), "back").toBe(9);
		expect(await neighbourAfter(10, 2), "the same page drawn sharper: still back").toBe(9);
	});

	it("draws a page again for a sharper zoom, but not past the scale it is drawn the same at (LESE-342)", async () => {
		const { renderer, draws } = fakeRenderer(50, { sharpestAt: 1 });
		const scheduler = createRenderScheduler(renderer, () => {}, { delayMs: 0 });
		const at = (scale: number) => () => scale;
		scheduler.showPages([10], [], at(0.5));
		draws[0].resolve();
		await flush();
		scheduler.showPages([10], [], at(1.2));
		expect(draws).toHaveLength(2);
		draws[1].resolve();
		await flush();
		scheduler.showPages([10], [], at(3));
		expect(draws, "an image already at its own size").toHaveLength(2);
		scheduler.showPages([10], [], at(0.6));
		expect(draws.at(-1)?.scale).toBe(0.6);
	});

	it("lets a blank page in view finish its draw at the old scale, then draws it at the new one (LESE-348)", async () => {
		const { renderer, draws } = fakeRenderer();
		const scheduler = createRenderScheduler(renderer, () => {}, { delayMs: 1e9 });
		scheduler.show(3, () => 0.8);
		scheduler.show(3, at1);
		expect(draws[0].signal.aborted).toBe(false);
		expect(draws).toHaveLength(1);
		draws[0].resolve();
		await flush();
		expect(scheduler.state(3)).toEqual({ status: "drawn", page: draws[0].page });
		expect(draws.map((d) => d.scale)).toEqual([0.8, 1]);
		scheduler.show(3, () => 2);
		expect(draws[1].signal.aborted, "a page already shown draws at its newest scale only").toBe(
			true,
		);
	});

	it("never draws again a page that shows the same at any scale, like an image page (LESE-348)", async () => {
		const { renderer, draws } = fakeRenderer(50, { sharpestAt: 0 });
		const scheduler = createRenderScheduler(renderer, () => {}, { delayMs: 1e9 });
		scheduler.show(3, () => 0.3);
		scheduler.show(3, () => 0.4);
		draws[0].resolve();
		await flush();
		scheduler.show(3, () => 3);
		expect(draws).toHaveLength(1);
		expect(scheduler.state(3).status).toBe("drawn");
	});

	it("frees a redrawn page's old pixels only once the new one took its place on screen (LESE-342)", async () => {
		const frames: FrameRequestCallback[] = [];
		vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
			frames.push(callback),
		);
		const nextFrame = () => {
			for (const callback of frames.splice(0)) callback(0);
		};
		try {
			const { renderer, draws } = fakeRenderer(50, { isShown: true });
			const scheduler = createRenderScheduler(renderer, () => {}, { delayMs: 0 });
			scheduler.showPages([10], [], () => 1);
			draws[0].resolve();
			await flush();
			scheduler.showPages([10], [], () => 2);
			draws[1].resolve();
			await flush();
			expect(scheduler.state(10)).toMatchObject({ page: draws[1].page });
			nextFrame();
			expect(draws[0].page.released, "still on screen until the render swaps it").toBe(false);
			Object.assign(draws[0].page.element, { isConnected: false });
			nextFrame();
			expect(draws[0].page.released, "freed in its own task, not in the frame").toBe(false);
			vi.advanceTimersByTime(0);
			expect(draws[0].page.released).toBe(true);
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("never draws more than three at once, whatever the renderer allows", async () => {
		const { renderer, draws, alive } = fakeRenderer(50, { drawsAtOnce: 8 });
		const scheduler = createRenderScheduler(renderer, () => {}, { delayMs: 0 });
		scheduler.showPages([10], [11, 12, 13, 14], at1);
		draws[0].resolve();
		await flush();
		expect(draws.filter((d) => !alive.has(d.page))).toHaveLength(MAX_PARALLEL_DRAWS);
	});

	it("counts a stopped draw that is still running against the lanes until it ends", async () => {
		const { renderer, draws, alive } = fakeRenderer(50, { drawsAtOnce: 3, lateAbort: true });
		const scheduler = createRenderScheduler(renderer, () => {}, { delayMs: 0 });
		const running = () =>
			draws
				.filter((d) => !d.signal.aborted && !d.page.released && !alive.has(d.page))
				.map((d) => d.index);
		scheduler.showPages([10], [11, 12, 13], at1);
		draws[0].resolve();
		await flush();
		expect(running()).toEqual([11, 12, 13]);
		scheduler.showPages([20], [21, 22], at1);
		await flush();
		expect(running(), "three decodes still run, the new page waits for one").toEqual([]);
		draws.find((d) => d.index === 11)?.resolve();
		await flush();
		expect(running()).toEqual([20]);
		expect(draws.find((d) => d.index === 11)?.page.released).toBe(true);
	});

	it("frees what left the window with three draws running, so no more stay alive than it holds", async () => {
		const { renderer, draws, alive } = fakeRenderer(200, { drawsAtOnce: 3 });
		const scheduler = createRenderScheduler(renderer, () => {}, { delayMs: 0 });
		const settle = async () => {
			for (let i = 0; i < 10; i++) {
				for (const d of draws) if (!d.signal.aborted) d.resolve();
				await flush();
			}
		};
		for (let page = 0; page < 60; page += 7) {
			scheduler.showPages(
				[page],
				[page + 1, page + 2, page + 3, page + 4, page + 5, page - 1].filter((i) => i >= 0),
				at1,
			);
			await settle();
			expect(alive.size, "its seven and the two that left last").toBeLessThanOrEqual(9);
		}
		scheduler.close();
		expect(alive.size).toBe(0);
	});

	it.each([
		20, 19,
	])("fast turns abort the superseded draw and go straight to page %i", async (to) => {
		const { renderer, draws } = fakeRenderer();
		const scheduler = createRenderScheduler(renderer, () => {});
		for (let page = 10; page <= to; page++) scheduler.show(page, at1);
		await flush();
		const open = draws.filter((d) => !d.signal.aborted);
		expect(open.map((d) => d.index)).toEqual([to]);
		expect(draws, "no draw for a page turned past while one was running").toHaveLength(2);
	});

	it("a neighbour still drawing yields to the page turned to", async () => {
		const { renderer, draws } = fakeRenderer();
		const scheduler = createRenderScheduler(renderer, () => {}, { delayMs: 0 });
		scheduler.show(10, at1);
		draws[0].resolve();
		await flush();
		expect(draws.at(-1)?.index).toBe(11);
		scheduler.show(12, at1);
		expect(draws.find((d) => d.index === 11)?.signal.aborted).toBe(true);
		await flush();
		expect(draws.filter((d) => !d.signal.aborted).at(-1)?.index).toBe(12);
	});

	it("measures a page before choosing its scale, so a neighbour is drawn at its own size", async () => {
		const sizeOf = (index: number) =>
			index === 11 ? { width: 400, height: 400 } : { width: 100, height: 100 };
		const { renderer, draws } = fakeRenderer(50, { sizeOf });
		const scaleFor = (size: PageSize) => 100 / size.width;
		const scheduler = createRenderScheduler(renderer, () => {}, { delayMs: 0 });
		scheduler.show(10, scaleFor);
		expect(draws).toHaveLength(0);
		await flush();
		expect(draws.map((d) => [d.index, d.scale])).toEqual([[10, 1]]);
		draws[0].resolve();
		await flush();
		expect(draws.map((d) => [d.index, d.scale])).toEqual([
			[10, 1],
			[11, 0.25],
		]);
	});

	it("drops a measure still waiting for its read when its page is dropped (LESE-393)", async () => {
		const { renderer } = fakeRenderer(50);
		const signals: AbortSignal[] = [];
		const waiting = {
			...renderer,
			size: () => null,
			measure: (_index: number, signal?: AbortSignal) => {
				if (signal) signals.push(signal);
				return new Promise<PageSize>(() => {});
			},
		};
		const scheduler = createRenderScheduler(waiting, () => {}, { delayMs: 1e9 });
		scheduler.show(0, at1);
		await flush();
		expect(signals).toHaveLength(1);
		expect(signals[0].aborted).toBe(false);
		scheduler.close();
		expect(signals[0].aborted).toBe(true);
	});

	it("a page whose size is no number fails instead of staying blank", async () => {
		const sizeOf = () => ({ width: Number.POSITIVE_INFINITY, height: 100 });
		const { renderer, draws } = fakeRenderer(50, { sizeOf });
		const onFail = vi.fn();
		const scheduler = createRenderScheduler(renderer, () => {}, { onFail, delayMs: 1e9 });
		scheduler.show(0, at1);
		await flush();
		expect(draws).toHaveLength(0);
		expect(scheduler.state(0)).toEqual({ status: "failed", reason: "page" });
		expect(onFail).toHaveBeenCalledTimes(1);
	});

	it("tells a page whose file could not be read from a broken page", async () => {
		const { renderer } = fakeRenderer(50);
		const failing = {
			...renderer,
			measure: async () => Promise.reject(new Error("FILE_READ_FAILED")),
		};
		const sizes = { ...failing, size: () => null };
		const onFail = vi.fn();
		const scheduler = createRenderScheduler(sizes, () => {}, { onFail, delayMs: 1e9 });
		scheduler.show(0, at1);
		await flush();
		expect(scheduler.state(0)).toEqual({ status: "failed", reason: "device" });
		expect(onFail).toHaveBeenCalledWith("device");
	});

	it("closing mid-draw aborts it and releases a draw that still finishes", async () => {
		const { renderer, draws, alive } = fakeRenderer(50, { lateAbort: true });
		const scheduler = createRenderScheduler(renderer, () => {});
		scheduler.show(4, at1);
		scheduler.close();
		expect(draws[0].signal.aborted).toBe(true);
		draws[0].resolve();
		await flush();
		expect(draws[0].page.released).toBe(true);
		expect(alive.size).toBe(0);
	});

	it("keeps at most the current page, its two neighbours and the two that left last alive, releasing the rest", async () => {
		const { renderer, draws, alive } = fakeRenderer();
		const scheduler = createRenderScheduler(renderer, () => {}, { delayMs: 0 });
		const settle = async () => {
			for (let i = 0; i < 10; i++) {
				for (const d of draws) if (!d.signal.aborted) d.resolve();
				await flush();
			}
		};
		for (let page = 0; page < 30; page++) {
			scheduler.show(page, at1);
			await settle();
			expect(alive.size, "three and the two that left last").toBeLessThanOrEqual(5);
		}
		expect([...alive].length).toBe(5);
		scheduler.close();
		expect(alive.size).toBe(0);
	});

	it("releases a page whose draw finished after it was turned past", async () => {
		const { renderer, draws } = fakeRenderer(50, { lateAbort: true });
		const scheduler = createRenderScheduler(renderer, () => {});
		scheduler.show(5, at1);
		const first = draws[0];
		scheduler.show(40, at1);
		first.resolve();
		await flush();
		expect(first.page.released).toBe(true);
		expect(scheduler.state(5).status).toBe("pending");
	});

	it("redraws a page at its new scale after a resize, keeping the old one until then", async () => {
		const { renderer, draws } = fakeRenderer();
		const scheduler = createRenderScheduler(renderer, () => {}, { delayMs: 1e9 });
		scheduler.show(3, at1);
		draws[0].resolve();
		await flush();
		scheduler.show(3, () => 2);
		expect(scheduler.state(3).status).toBe("drawn");
		expect(draws.at(-1)?.scale).toBe(2);
		draws.at(-1)?.resolve();
		await flush();
		expect(draws[0].page.released).toBe(true);
	});

	it("keeps a page that lays itself out at any scale through a resize", async () => {
		const { renderer, draws } = fakeRenderer();
		const scheduler = createRenderScheduler(renderer, () => {}, { delayMs: 1e9 });
		scheduler.show(3, at1);
		draws[0].page.anyScale = true;
		draws[0].resolve();
		await flush();
		scheduler.show(3, () => 2);
		expect(draws).toHaveLength(1);
		expect(scheduler.state(3)).toEqual({ status: "drawn", page: draws[0].page });
	});

	it("marks a failed page, reports it, and draws it again on Try again", async () => {
		const { renderer, draws } = fakeRenderer();
		const onFail = vi.fn();
		const scheduler = createRenderScheduler(renderer, () => {}, { onFail, delayMs: 1e9 });
		scheduler.show(0, at1);
		draws[0].reject();
		await flush();
		expect(scheduler.state(0).status).toBe("failed");
		expect(onFail).toHaveBeenCalledTimes(1);
		scheduler.retry(0);
		expect(draws).toHaveLength(2);
		draws[1].resolve();
		await flush();
		expect(scheduler.state(0).status).toBe("drawn");
	});

	it("never draws at a scale that is no number, and says the page can't be shown", async () => {
		const { renderer, draws } = fakeRenderer();
		const scheduler = createRenderScheduler(renderer, () => {}, { delayMs: 1e9 });
		scheduler.show(0, () => Number.NaN);
		await flush();
		expect(draws).toHaveLength(0);
		expect(scheduler.state(0).status).toBe("failed");
	});

	it("an aborted draw is not a failure", async () => {
		const { renderer } = fakeRenderer();
		const onFail = vi.fn();
		const scheduler = createRenderScheduler(renderer, () => {}, { onFail });
		scheduler.show(0, at1);
		scheduler.show(30, at1);
		await flush();
		expect(onFail).not.toHaveBeenCalled();
		expect(scheduler.state(0).status).toBe("pending");
	});
});
