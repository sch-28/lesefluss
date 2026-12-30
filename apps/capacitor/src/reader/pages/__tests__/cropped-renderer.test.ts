import { describe, expect, it, vi } from "vitest";
import { contentBox } from "../content-box";
import { wholeSize } from "../crop-box";
import { croppedRenderer } from "../cropped-renderer";
import type { PageRect } from "../page-content";
import type { DrawnArea, PageRenderer } from "../page-renderer";
import { rotatedRenderer } from "../rotated-renderer";
import { measureWindow } from "../strip-measure";

/** A white page `width`×`height` with ink filling `ink` (px), and a few specks. */
function page(
	width: number,
	height: number,
	ink: { x: number; y: number; w: number; h: number } | null,
	specks: [number, number][] = [],
) {
	const pixels = new Uint8ClampedArray(width * height * 4).fill(255);
	const dark = (x: number, y: number) =>
		pixels.fill(0, (y * width + x) * 4, (y * width + x) * 4 + 3);
	if (ink)
		for (let y = ink.y; y < ink.y + ink.h; y++)
			for (let x = ink.x; x < ink.x + ink.w; x++) dark(x, y);
	for (const [x, y] of specks) dark(x, y);
	return pixels;
}

describe("contentBox (LESE-284)", () => {
	it("trims a wide white border to the content, a little padding kept, past scan specks", () => {
		const box = contentBox(
			page(200, 300, { x: 40, y: 50, w: 120, h: 200 }, [
				[3, 3],
				[196, 290],
			]),
			200,
			300,
		);
		expect(box).not.toBeNull();
		const { x, y, width, height } = box as PageRect;
		expect(x).toBeGreaterThan(0.17);
		expect(x).toBeLessThanOrEqual(0.2);
		expect(x + width).toBeGreaterThanOrEqual(0.8);
		expect(x + width).toBeLessThan(0.83);
		expect(y).toBeLessThanOrEqual(50 / 300);
		expect(y + height).toBeGreaterThanOrEqual(250 / 300);
	});

	it("leaves a page with no clear border, a full picture or a blank page uncropped", () => {
		expect(contentBox(page(200, 300, { x: 2, y: 2, w: 196, h: 296 }), 200, 300)).toBeNull();
		expect(contentBox(page(200, 300, null), 200, 300)).toBeNull();
	});

	it("keeps the whole length of a side holding too little to fill the screen by", () => {
		const box = contentBox(page(200, 300, { x: 40, y: 140, w: 120, h: 10 }), 200, 300) as PageRect;
		expect(box.y).toBe(0);
		expect(box.height).toBe(1);
		expect(box.width).toBeLessThan(0.7);
	});
});

const crop: PageRect = { x: 0.1, y: 0.2, width: 0.8, height: 0.5 };
function fileOf(found: PageRect | null) {
	const drawn = (scale: number, area: PageRect): DrawnArea => ({
		element: document.createElement("canvas"),
		scale,
		area,
		release: vi.fn(),
	});
	const file = {
		pageCount: 2,
		size: () => ({ width: 1000, height: 1000 }),
		measure: vi.fn(async () => ({ width: 1000, height: 1000 })),
		draw: vi.fn(async (_index: number, scale: number) =>
			drawn(scale, { x: 0, y: 0, width: 1, height: 1 }),
		),
		drawArea: vi.fn(async (_index: number, scale: number, area: PageRect) => drawn(scale, area)),
		links: vi.fn(async () => [{ rect: crop, target: { kind: "page" as const, page: 1 } }]),
		close: vi.fn(async () => {}),
	} satisfies PageRenderer;
	return { file, renderer: croppedRenderer(file, true, () => found) };
}

describe("croppedRenderer (LESE-284)", () => {
	it("is the file itself while off, and the same wrapper each time it is on", () => {
		const { file, renderer } = fileOf(crop);
		expect(croppedRenderer(file, false)).toBe(file);
		expect(croppedRenderer(file, true)).toBe(renderer);
	});

	it("is measured by a strip only near the view, since each measure draws the page", () => {
		const { file, renderer } = fileOf(crop);
		const near = { first: 40, middle: 41, last: 42, heading: 1 as const };
		expect(measureWindow(file, near, 0).radius).toBe(file.pageCount);
		expect(measureWindow(renderer, near, 0)).toEqual({ from: 41, radius: 4 });
	});

	it("measures the trimmed page and draws only its content; the whole size and crop stay known", async () => {
		const { file, renderer } = fileOf(crop);
		expect(renderer.size(0), "unknown until measured").toBeNull();
		expect(await renderer.measure(0)).toEqual({ width: 800, height: 500 });
		expect(renderer.size(0)).toEqual({ width: 800, height: 500 });
		expect(renderer.cropOf?.(0)).toEqual(crop);
		expect(wholeSize(renderer, 0)).toEqual({ width: 1000, height: 1000 });
		await renderer.draw(0, 2, new AbortController().signal);
		expect(file.drawArea).toHaveBeenLastCalledWith(0, 2, crop, expect.any(AbortSignal));
		await renderer.close();
		expect(file.close, "the file stays open for the whole view").not.toHaveBeenCalled();
	});

	it("maps a tile of the trimmed page onto the whole page and back", async () => {
		const { file, renderer } = fileOf(crop);
		const drawn = await renderer.drawArea?.(
			0,
			4,
			{ x: 0.5, y: 0.5, width: 0.5, height: 0.5 },
			new AbortController().signal,
		);
		const asked = file.drawArea.mock.lastCall?.[2];
		expect(asked?.x).toBeCloseTo(0.5);
		expect(asked?.y).toBeCloseTo(0.45);
		expect(asked?.width).toBeCloseTo(0.4);
		expect(asked?.height).toBeCloseTo(0.25);
		expect(drawn?.area.x).toBeCloseTo(0.5);
		expect(drawn?.area.height).toBeCloseTo(0.5);
	});

	it("draws a page without a border whole, and keeps links on the whole page", async () => {
		const { file, renderer } = fileOf(null);
		expect(await renderer.measure(1)).toEqual({ width: 1000, height: 1000 });
		await renderer.draw(1, 1, new AbortController().signal);
		expect(file.draw).toHaveBeenCalledTimes(2);
		expect(renderer.cropOf?.(1)).toBeNull();
		expect((await renderer.links?.(1))?.[0].rect).toEqual(crop);
	});

	it("turns its crop with the page", async () => {
		const { renderer } = fileOf(crop);
		await renderer.measure(0);
		const turned = rotatedRenderer(renderer, 90);
		const turnedCrop = turned.cropOf?.(0) as PageRect;
		expect(turnedCrop.x).toBeCloseTo(0.3);
		expect(turnedCrop.y).toBeCloseTo(0.1);
		expect(turnedCrop.width).toBeCloseTo(0.5);
		expect(turnedCrop.height).toBeCloseTo(0.8);
		expect(turned.size(0)).toEqual({ width: 500, height: 800 });
	});
});
