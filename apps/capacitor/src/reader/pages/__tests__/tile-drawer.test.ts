import { describe, expect, it, vi } from "vitest";
import type { DetailWish } from "../page-detail";
import type { DrawnArea } from "../page-renderer";
import { createTileDrawer } from "../tile-drawer";

type Pending = {
	index: number;
	scale: number;
	area: DetailWish["area"];
	signal: AbortSignal;
	land: () => DrawnArea;
};

function setup(keptArea = Number.POSITIVE_INFINITY) {
	const pending: Pending[] = [];
	const drawArea = vi.fn(
		(index: number, scale: number, area: DetailWish["area"], signal: AbortSignal) =>
			new Promise<DrawnArea | null>((resolve) => {
				const element = document.createElement("canvas");
				element.width = 100;
				element.height = 100;
				const drawn = { element, scale, area, release: vi.fn() };
				pending.push({
					index,
					scale,
					area,
					signal,
					land: () => {
						resolve(drawn);
						return drawn;
					},
				});
			}),
	);
	const onChange = vi.fn();
	const drawer = createTileDrawer(drawArea, onChange, { keptArea });
	return { pending, drawArea, onChange, drawer };
}

const tile = (col: number, scale = 4, index = 0, inView = true): DetailWish => ({
	index,
	scale,
	col,
	row: 0,
	inView,
	area: { x: col * 0.25, y: 0, width: 0.25, height: 0.25 },
});
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("createTileDrawer (LESE-281)", () => {
	it("draws two tiles at once in wish order, and on a pan draws only the new tile", async () => {
		const { pending, drawArea, drawer } = setup();
		drawer.want([tile(0), tile(1), tile(2)]);
		expect(drawArea).toHaveBeenCalledTimes(2);
		pending[0].land();
		await flush();
		expect(drawArea).toHaveBeenCalledTimes(3);
		pending[1].land();
		pending[2].land();
		await flush();
		expect(drawer.shown(0)).toHaveLength(3);

		drawer.want([tile(1), tile(2), tile(3)]);
		expect(drawArea).toHaveBeenCalledTimes(4);
		expect(pending[3].area.x).toBe(0.75);
		expect(drawer.shown(0), "a tile panned off stays for a pan back").toHaveLength(3);
	});

	it("keeps an old scale's tiles under the view until the new scale covers it", async () => {
		const { pending, drawer } = setup();
		drawer.want([tile(0, 2)]);
		const old = pending[0].land();
		await flush();
		drawer.want([tile(0, 4), tile(1, 4)]);
		pending[1].land();
		await flush();
		expect(drawer.shown(0).map((d) => d.element)).toContain(old.element);
		expect(drawer.shown(0)[0].element, "the old scale lies under the new").toBe(old.element);
		pending[2].land();
		await flush();
		expect(drawer.shown(0)).toHaveLength(2);
		expect(old.release).toHaveBeenCalled();
	});

	it("stops draws on null and frees a draw that lands after its stop", async () => {
		const { pending, drawer } = setup();
		drawer.want([tile(0)]);
		const shown = pending[0].land();
		await flush();
		drawer.want([tile(0), tile(1)]);
		drawer.want(null);
		expect(pending[1].signal.aborted).toBe(true);
		const late = pending[1].land();
		await flush();
		expect(late.release).toHaveBeenCalled();
		expect(drawer.shown(0).map((d) => d.element)).toEqual([shown.element]);
	});

	it("frees a page's tiles once it is no longer wished for, and every tile on clear", async () => {
		const { pending, drawer } = setup();
		drawer.want([tile(0, 4, 0), tile(0, 4, 1)]);
		const first = pending[0].land();
		const second = pending[1].land();
		await flush();
		drawer.want([tile(0, 4, 1)]);
		expect(first.release).toHaveBeenCalled();
		expect(drawer.shown(0)).toEqual([]);
		drawer.clear();
		expect(second.release).toHaveBeenCalled();
		expect(drawer.shown(1)).toEqual([]);
	});

	it("frees tiles out of view oldest first past its kept budget, never a wished one", async () => {
		const { pending, drawer } = setup(100 * 100 * 2);
		drawer.want([tile(0), tile(1)]);
		const [a, b] = [pending[0].land(), pending[1].land()];
		await flush();
		drawer.want([tile(2)]);
		const c = pending[2].land();
		await flush();
		expect(a.release).toHaveBeenCalled();
		expect(b.release).not.toHaveBeenCalled();
		expect(c.release).not.toHaveBeenCalled();
	});

	it("goes on past a page that lays itself out, and does not ask its tiles again", async () => {
		const drawArea = vi.fn(async () => null);
		const drawer = createTileDrawer(drawArea, () => {});
		drawer.want([tile(0), tile(1), tile(2)]);
		await flush();
		expect(drawArea).toHaveBeenCalledTimes(3);
		drawer.want([tile(0), tile(1), tile(2)]);
		expect(drawArea).toHaveBeenCalledTimes(3);
		expect(drawer.shown(0)).toEqual([]);
	});

	it("keeps every wished tile even past its kept budget", async () => {
		const { pending, drawer } = setup(100 * 100);
		drawer.want([tile(0), tile(1)]);
		const landed = [pending[0].land(), pending[1].land()];
		await flush();
		drawer.want([tile(0), tile(1)]);
		for (const drawn of landed) expect(drawn.release).not.toHaveBeenCalled();
		expect(drawer.shown(0)).toHaveLength(2);
	});

	it("asks a stopped tile again once it is wished again, but never one that failed, until clear", async () => {
		const rejects: ((error: Error) => void)[] = [];
		const drawArea = vi.fn(
			(_index: number, _scale: number, _area: DetailWish["area"], signal: AbortSignal) =>
				new Promise<DrawnArea | null>((_, reject) => {
					rejects.push(reject);
					signal.addEventListener("abort", () => reject(new DOMException("stopped", "AbortError")));
				}),
		);
		const drawer = createTileDrawer(drawArea, () => {});
		drawer.want([tile(0), tile(1)]);
		drawer.want(null);
		await flush();
		drawer.want([tile(0), tile(1)]);
		expect(drawArea, "both stopped tiles asked again").toHaveBeenCalledTimes(4);
		rejects[3](new Error("broken page"));
		await flush();
		drawer.want([tile(0), tile(1)]);
		expect(drawArea, "the failed tile is not asked again").toHaveBeenCalledTimes(4);
		drawer.clear();
		await flush();
		drawer.want([tile(0), tile(1)]);
		expect(drawArea, "clear forgets the failure").toHaveBeenCalledTimes(6);
	});
});
