import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "@/test/render";
import type { DetailWish } from "../page-detail";
import type { DrawnArea, PageRenderer } from "../page-renderer";
import { type PageDetail, usePageDetail } from "../use-page-detail";

type Pending = { wish: DetailWish; signal: AbortSignal; land: () => DrawnArea };
const pending: Pending[] = [];
const draw = (index: number, scale: number, area: DetailWish["area"], signal: AbortSignal) =>
	new Promise<DrawnArea | null>((resolve) => {
		const element = document.createElement("canvas");
		const drawn = { element, scale, area, release: vi.fn() };
		pending.push({
			wish: { index, scale, area, col: 0, row: 0, inView: true },
			signal,
			land: () => {
				resolve(drawn);
				return drawn;
			},
		});
	});
const drawArea = vi.fn(draw);
beforeEach(() => {
	drawArea.mockImplementation(draw);
});
const renderer = { pageCount: 3, drawArea } as unknown as PageRenderer;

let detailOf: (index: number) => readonly PageDetail[] = () => [];
function Probe({ wishes }: { wishes: DetailWish[] | null }) {
	detailOf = usePageDetail(renderer, wishes);
	return null;
}

const wish = (index: number, col = 0, scale = 3): DetailWish => ({
	index,
	scale,
	col,
	row: 0,
	inView: true,
	area: { x: col * 0.5, y: 0, width: 0.5, height: 0.5 },
});
const shownOf = (index: number) => detailOf(index).map((detail) => detail.element);
const flush = () => act(async () => {});

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	pending.length = 0;
	drawArea.mockClear();
});

describe("usePageDetail (LESE-347, LESE-281)", () => {
	it("shows a tile only once drawn, and frees an old scale's after the new one covers it", async () => {
		view = await render(<Probe wishes={[wish(0)]} />);
		expect(detailOf(0)).toEqual([]);
		const first = pending[0].land();
		await flush();
		expect(shownOf(0)).toEqual([first.element]);

		await view.rerender(<Probe wishes={[wish(0, 0, 4)]} />);
		expect(shownOf(0), "the old tile stays until the new one is drawn").toEqual([first.element]);
		const second = pending[1].land();
		await flush();
		expect(shownOf(0)).toEqual([second.element]);
		expect(first.release).toHaveBeenCalled();
	});

	it("holds what is shown and stops draws underway while paused; frees all with no wishes and on unmount", async () => {
		view = await render(<Probe wishes={[wish(0)]} />);
		const shown = pending[0].land();
		await flush();
		await view.rerender(<Probe wishes={[wish(0, 1), wish(1)]} />);
		const underway = pending.slice(1);
		await view.rerender(<Probe wishes={null} />);
		expect(underway.every(({ signal }) => signal.aborted)).toBe(true);
		expect(shownOf(0)).toEqual([shown.element]);
		const late = underway[0].land();
		await flush();
		expect(late.release, "a draw that lands after its stop is freed").toHaveBeenCalled();
		expect(drawArea).toHaveBeenCalledTimes(3);

		await view.rerender(<Probe wishes={[]} />);
		await flush();
		expect(detailOf(0)).toEqual([]);
		expect(shown.release).toHaveBeenCalled();

		await view.rerender(<Probe wishes={[wish(2)]} />);
		const last = pending.at(-1)?.land();
		await flush();
		view.unmount();
		view = undefined;
		expect(last?.release).toHaveBeenCalled();
	});
});
