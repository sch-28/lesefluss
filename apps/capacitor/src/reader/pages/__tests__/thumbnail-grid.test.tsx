import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { flush, type Rendered, render } from "@/test/render";
import type { DrawnPage, PageRenderer } from "../page-renderer";
import { SPINNER_DELAY_MS } from "../use-late";

vi.mock("../use-box", () => ({ useBox: () => ({ width: 358, height: 600 }) }));

const { ThumbnailGrid } = await import("../thumbnail-grid");

/** A 500-page book whose draws finish only when the test lets them, to count them in flight. */
function bookOf(pageCount = 500) {
	const inFlight: { index: number; finish: () => void }[] = [];
	const drawn: number[] = [];
	const released: number[] = [];
	let mostAtOnce = 0;
	const renderer: PageRenderer = {
		pageCount,
		size: () => ({ width: 100, height: 150 }),
		measure: async () => ({ width: 100, height: 150 }),
		draw: (index, scale) =>
			new Promise<DrawnPage>((resolve) => {
				inFlight.push({
					index,
					finish: () => {
						drawn.push(index);
						resolve({
							element: document.createElement("canvas"),
							scale,
							release: () => released.push(index),
						});
					},
				});
				mostAtOnce = Math.max(mostAtOnce, inFlight.length);
			}),
		close: async () => {},
	};
	const finishAll = async () => {
		for (let i = 0; i < 100 && inFlight.length; i++) {
			await act(async () => inFlight.shift()?.finish());
			await flush();
		}
	};
	return {
		renderer,
		finishAll,
		drawn,
		released,
		inFlight,
		mostAtOnce: () => mostAtOnce,
	};
}

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	vi.useRealTimers();
});

const cells = () => [
	...(view?.container.querySelectorAll<HTMLButtonElement>("button[data-page]") ?? []),
];

describe("page thumbnails", () => {
	it("open at the current page, marked, with only the rows near it in the page", async () => {
		const book = bookOf();
		view = await render(<ThumbnailGrid renderer={book.renderer} current={250} onPick={vi.fn()} />);
		await flush();
		const current = view.container.querySelector("[aria-current=page]");
		expect(current?.getAttribute("data-page")).toBe("251");
		expect(current?.getAttribute("aria-label")).toContain("251");
		expect(cells().length).toBeGreaterThan(3);
		expect(cells().length).toBeLessThan(40);
	});

	it("draw one page at a time and stop at the rows in view", async () => {
		const book = bookOf();
		view = await render(<ThumbnailGrid renderer={book.renderer} current={0} onPick={vi.fn()} />);
		await flush();
		await new Promise((resolve) => setTimeout(resolve, 200));
		await book.finishAll();
		await new Promise((resolve) => setTimeout(resolve, 200));
		await book.finishAll();
		expect(book.mostAtOnce()).toBe(1);
		expect(book.drawn.length).toBeGreaterThan(0);
		expect(book.drawn.length).toBe(cells().length);
		expect(Math.max(...book.drawn)).toBeLessThan(40);
	});

	it("free every drawn page when it closes", async () => {
		const book = bookOf(6);
		view = await render(<ThumbnailGrid renderer={book.renderer} current={0} onPick={vi.fn()} />);
		await flush();
		await book.finishAll();
		await new Promise((resolve) => setTimeout(resolve, 200));
		await book.finishAll();
		view.unmount();
		view = undefined;
		expect(book.released.sort()).toEqual(book.drawn.sort());
	});

	it("show a quiet spinner on the sheet while a page is slow, no white box, and white paper once drawn (LESE-342)", async () => {
		const book = bookOf(1);
		view = await render(<ThumbnailGrid renderer={book.renderer} current={0} onPick={vi.fn()} />);
		await flush();
		const cell = () => cells()[0];
		const holder = () => cell()?.querySelector("span > span:last-child");
		expect(holder()?.className).not.toContain("bg-white");
		expect(cell()?.querySelector('[data-testid="page-loading"]'), "quiet at first").toBeNull();
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, SPINNER_DELAY_MS + 50));
		});
		expect(cell()?.querySelector('[data-testid="page-loading"]')).not.toBeNull();
		await book.finishAll();
		expect(cell()?.querySelector('[data-testid="page-loading"]')).toBeNull();
		expect(holder()?.className).toContain("bg-white");
	});

	it("hand the tapped page over and nothing else", async () => {
		const onPick = vi.fn();
		const book = bookOf();
		view = await render(<ThumbnailGrid renderer={book.renderer} current={250} onPick={onPick} />);
		await flush();
		const target = cells().find((cell) => cell.dataset.page === "252");
		await act(async () => target?.click());
		expect(onPick).toHaveBeenCalledExactlyOnceWith(251);
	});

	it("load nothing while scrolled, then the rows where it rests, freeing those left behind", async () => {
		const book = bookOf();
		view = await render(<ThumbnailGrid renderer={book.renderer} current={0} onPick={vi.fn()} />);
		await flush();
		await new Promise((resolve) => setTimeout(resolve, 200));
		await book.finishAll();
		const early = [...book.drawn];
		const grid = view.container.querySelector<HTMLElement>("[data-testid=page-thumbnails]");
		if (!grid) throw new Error("no grid");
		let top = 0;
		Object.defineProperty(grid, "scrollTop", { configurable: true, get: () => top, set: () => {} });
		for (const at of [5000, 10000, 15000]) {
			top = at;
			await act(async () => grid.dispatchEvent(new Event("scroll", { bubbles: true })));
		}
		expect(book.inFlight).toHaveLength(0);
		await new Promise((resolve) => setTimeout(resolve, 200));
		await book.finishAll();
		await new Promise((resolve) => setTimeout(resolve, 200));
		await book.finishAll();
		const shown = cells().map((cell) => Number(cell.dataset.page) - 1);
		expect(Math.min(...shown)).toBeGreaterThan(100);
		expect(book.drawn.filter((page) => !early.includes(page))).toEqual(
			expect.arrayContaining(shown),
		);
		expect(
			early.filter((page) => !book.released.includes(page)).length,
			"only the two that left last stay drawn",
		).toBeLessThanOrEqual(2);
	});
});
