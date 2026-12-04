import { afterEach, describe, expect, it, vi } from "vitest";
import type { PageRect } from "../page-content";
import type { PageRenderer } from "../page-renderer";
import { rotatedRect, rotatedRenderer, rotatedSize } from "../rotated-renderer";

const decoded = vi.hoisted(() => ({ calls: [] as unknown[][], closed: 0 }));
vi.mock("../decode-bitmap", () => ({
	decodeBitmap: async (...args: unknown[]) => {
		decoded.calls.push(args);
		return { close: () => void decoded.closed++ };
	},
}));

const rect: PageRect = { x: 0.1, y: 0.2, width: 0.3, height: 0.1 };

function fileOf(overrides: Partial<PageRenderer> = {}) {
	const close = vi.fn(async () => {});
	const renderer: PageRenderer = {
		pageCount: 3,
		size: () => ({ width: 100, height: 200 }),
		measure: async () => ({ width: 100, height: 200 }),
		draw: () => new Promise(() => {}),
		links: async () => [{ rect, target: { kind: "page", page: 2 } }],
		textLines: async () => [{ top: 0, bottom: 0.1, text: "a line" }],
		close,
		...overrides,
	};
	return { renderer, close };
}

describe("rotated pages", () => {
	it("swap a page's sides on a quarter turn only", () => {
		const size = { width: 100, height: 200 };
		expect(rotatedSize(size, 0)).toEqual(size);
		expect(rotatedSize(size, 90)).toEqual({ width: 200, height: 100 });
		expect(rotatedSize(size, 180)).toEqual(size);
		expect(rotatedSize(size, 270)).toEqual({ width: 200, height: 100 });
	});

	it("turn a link's box clockwise with the page", () => {
		const close = (a: PageRect, b: PageRect) => {
			for (const k of ["x", "y", "width", "height"] as const) expect(a[k]).toBeCloseTo(b[k]);
		};
		close(rotatedRect(rect, 90), { x: 0.7, y: 0.1, width: 0.1, height: 0.3 });
		close(rotatedRect(rect, 180), { x: 0.6, y: 0.7, width: 0.3, height: 0.1 });
		close(rotatedRect(rect, 270), { x: 0.2, y: 0.6, width: 0.1, height: 0.3 });
		close(rotatedRect(rotatedRect(rect, 90), 270), rect);
		close(rotatedRect(rotatedRect(rect, 180), 180), rect);
	});

	it("leave an upright book's renderer as it is", () => {
		const { renderer } = fileOf();
		expect(rotatedRenderer(renderer, 0)).toBe(renderer);
	});

	it("keep the page count, turn sizes and links, and drop the text lines", async () => {
		const { renderer } = fileOf();
		const turned = rotatedRenderer(renderer, 90);
		expect(turned.pageCount).toBe(3);
		expect(turned.size(0)).toEqual({ width: 200, height: 100 });
		expect(await turned.measure(1)).toEqual({ width: 200, height: 100 });
		const [link] = (await turned.links?.(0)) ?? [];
		expect(link?.target).toEqual({ kind: "page", page: 2 });
		expect(link?.rect.x).toBeCloseTo(0.7);
		expect(turned.textLines).toBeUndefined();
	});

	it("have no links when the file has none", () => {
		const { renderer } = fileOf({ links: undefined });
		expect(rotatedRenderer(renderer, 180).links).toBeUndefined();
	});

	it("never close the file under the view", async () => {
		const { renderer, close } = fileOf();
		await rotatedRenderer(renderer, 270).close();
		expect(close).not.toHaveBeenCalled();
	});

	it("turn a box that lays itself out inside one of the turned shape, and free it with the page", async () => {
		const inner = document.createElement("div");
		inner.dataset.pictureOnly = "";
		const release = vi.fn();
		const { renderer } = fileOf({
			draw: async () => ({ element: inner, scale: 1, anyScale: true, release }),
		});
		const drawn = await rotatedRenderer(renderer, 90).draw(0, 1, new AbortController().signal);
		expect(drawn.anyScale).toBe(true);
		expect(drawn.element).not.toBe(inner);
		expect(drawn.element.contains(inner)).toBe(true);
		expect(drawn.element.dataset.pictureOnly).toBe("");
		expect(inner.style.transform).toContain("rotate(90deg)");
		drawn.release();
		expect(release).toHaveBeenCalledOnce();
	});

	it("drop the wide-page hints on a quarter turn only, as a wide page is then tall", () => {
		const { renderer } = fileOf({ doublePages: new Set([1]), spreadHints: [1] } as never);
		expect(rotatedRenderer(renderer, 90).doublePages).toBeUndefined();
		expect(rotatedRenderer(renderer, 270).spreadHints).toBeUndefined();
		expect(rotatedRenderer(renderer, 180).doublePages).toBe(renderer.doublePages);
	});

	describe("draw a drawn page turned onto a canvas of the turned shape", () => {
		afterEach(() => {
			vi.restoreAllMocks();
			vi.unstubAllGlobals();
		});

		it.each([
			[90, [200, 0]],
			[180, [100, 200]],
			[270, [0, 100]],
		] as const)("at %i°, freeing the file's canvas at once and its own with the page", async (turn, to) => {
			const ctx = { translate: vi.fn(), rotate: vi.fn(), drawImage: vi.fn() };
			vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as never);
			const source = document.createElement("canvas");
			source.width = 100;
			source.height = 200;
			const release = vi.fn();
			const { renderer } = fileOf({ draw: async () => ({ element: source, scale: 2, release }) });
			const drawn = await rotatedRenderer(renderer, turn).draw(0, 2, new AbortController().signal);
			const canvas = drawn.element as HTMLCanvasElement;
			expect(canvas).not.toBe(source);
			expect([canvas.width, canvas.height]).toEqual(turn === 180 ? [100, 200] : [200, 100]);
			expect(ctx.translate).toHaveBeenCalledWith(...to);
			expect(ctx.rotate).toHaveBeenCalledWith((turn * Math.PI) / 180);
			expect(ctx.drawImage).toHaveBeenCalledWith(source, 0, 0, 100, 200);
			expect(drawn.scale).toBe(2);
			expect(release).toHaveBeenCalledOnce();
			drawn.release();
			expect(canvas.width).toBe(0);
		});

		function imagePageOf(scale: number) {
			const image = document.createElement("img");
			image.src = "blob:page";
			Object.defineProperty(image, "naturalWidth", { value: 2000 });
			Object.defineProperty(image, "naturalHeight", { value: 3000 });
			const release = vi.fn();
			const { renderer } = fileOf({
				draw: async () => ({ element: image, scale, sharpestAt: 0, release }),
			});
			return { renderer, release };
		}

		it("turns a page shown as an image at the size it is shown, resized in the decode worker (LESE-348, LESE-351)", async () => {
			const ctx = { translate: vi.fn(), rotate: vi.fn(), drawImage: vi.fn() };
			vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as never);
			const blob = new Blob(["jpeg"]);
			const fetched = vi.fn(async () => ({ blob: async () => blob }));
			vi.stubGlobal("fetch", fetched);
			decoded.calls = [];
			decoded.closed = 0;
			for (const [scale, size] of [
				[0.5, [1000, 1500]],
				[2, [2000, 3000]],
			] as const) {
				const { renderer, release } = imagePageOf(scale);
				const drawn = await rotatedRenderer(renderer, 90).draw(
					0,
					scale,
					new AbortController().signal,
				);
				const canvas = drawn.element as HTMLCanvasElement;
				expect(canvas).toBeInstanceOf(HTMLCanvasElement);
				expect([canvas.width, canvas.height]).toEqual([size[1], size[0]]);
				expect(decoded.calls.at(-1)).toEqual([
					blob,
					{ resizeWidth: size[0], resizeHeight: size[1], resizeQuality: "high" },
				]);
				const [bitmap, ...at] = ctx.drawImage.mock.lastCall ?? [];
				expect(bitmap, "the main thread only turns the worker's bitmap").not.toBeInstanceOf(
					HTMLImageElement,
				);
				expect(at).toEqual([0, 0, ...size]);
				expect(drawn.sharpestAt, "a turned copy is drawn again for a sharper zoom").toBe(1);
				expect(release).toHaveBeenCalledOnce();
			}
			expect(fetched).toHaveBeenCalledWith("blob:page");
			expect(decoded.closed).toBe(2);
		});

		it("drops an image page's turn that was stopped while it decoded, freeing both (LESE-351)", async () => {
			vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({} as never);
			vi.stubGlobal("fetch", async () => ({ blob: async () => new Blob(["jpeg"]) }));
			decoded.closed = 0;
			const { renderer, release } = imagePageOf(0.5);
			const stop = new AbortController();
			const drawing = rotatedRenderer(renderer, 90).draw(0, 0.5, stop.signal);
			stop.abort();
			await expect(drawing).rejects.toThrow("Aborted");
			expect(release).toHaveBeenCalledOnce();
			expect(decoded.closed).toBe(1);
		});

		it("draw the part asked of the upright page and turn it back over the turned page (LESE-347)", async () => {
			const ctx = { translate: vi.fn(), rotate: vi.fn(), drawImage: vi.fn() };
			vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as never);
			const source = document.createElement("canvas");
			const release = vi.fn();
			const drawArea = vi.fn(async (_: number, __: number, area: PageRect) => ({
				element: source,
				scale: 2,
				release,
				area,
			}));
			const { renderer } = fileOf({ drawArea });
			const turned = rotatedRenderer(renderer, 90);
			const drawn = await turned.drawArea?.(0, 2, rect, new AbortController().signal);
			expect(drawArea.mock.calls[0][2]).toEqual(rotatedRect(rect, 270));
			for (const [key, value] of Object.entries(rect))
				expect(drawn?.area[key as keyof PageRect]).toBeCloseTo(value, 9);
			expect(release).toHaveBeenCalledOnce();

			const box = { element: document.createElement("div"), scale: 1, anyScale: true, release };
			const { renderer: text } = fileOf({ drawArea: async () => ({ ...box, area: rect }) });
			const none = await rotatedRenderer(text, 90).drawArea?.(
				0,
				2,
				rect,
				new AbortController().signal,
			);
			expect(none, "a page that lays itself out has no detail").toBeNull();
			expect(release).toHaveBeenCalledTimes(2);
			expect(rotatedRenderer(fileOf().renderer, 90).drawArea).toBeUndefined();
		});

		it("frees the file's canvas when there is no context to turn it on", async () => {
			vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
			const release = vi.fn();
			const source = document.createElement("canvas");
			const { renderer } = fileOf({ draw: async () => ({ element: source, scale: 1, release }) });
			await expect(
				rotatedRenderer(renderer, 90).draw(0, 1, new AbortController().signal),
			).rejects.toThrow("PAGE_NO_CANVAS");
			expect(release).toHaveBeenCalledOnce();
		});
	});
});
