import { pngHeader } from "@lesefluss/book-import/test-fixtures/build-cbz";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { drawPage } from "../image-page";

/** A PNG header of colour type `colour` (2: RGB, 6: with alpha) whose first chunk after IHDR is IDAT. */
const png = (colour: number) => {
	const head = pngHeader(800, 1200);
	head[25] = colour;
	return new Uint8Array([...head, 0, 0, 0, 0, ...new TextEncoder().encode("IDAT"), 0, 0, 0, 0]);
};

const decode = vi.fn<() => Promise<void>>();
const urls = { made: [] as string[], revoked: [] as string[] };

beforeEach(() => {
	decode.mockResolvedValue(undefined);
	vi.spyOn(HTMLImageElement.prototype, "decode").mockImplementation(decode);
	urls.made = [];
	urls.revoked = [];
	vi.spyOn(URL, "createObjectURL").mockImplementation(() => {
		const url = `blob:page-${urls.made.length}`;
		urls.made.push(url);
		return url;
	});
	vi.spyOn(URL, "revokeObjectURL").mockImplementation((url) => {
		urls.revoked.push(url);
	});
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("drawing a whole comic page (LESE-348)", () => {
	it("shows an opaque page as an image decoded before it is handed over, and frees its bytes on release", async () => {
		const drawn = await drawPage(png(2), 0.5, new AbortController().signal);
		const image = drawn.element as HTMLImageElement;
		expect(image).toBeInstanceOf(HTMLImageElement);
		expect(image.getAttribute("src")).toBe(urls.made[0]);
		expect(decode).toHaveBeenCalledOnce();
		expect(drawn.scale).toBe(0.5);
		expect(drawn.sharpestAt, "it holds every pixel, so no new scale draws it again").toBe(0);
		expect(image.decoding, "a zoomed image never shows blank while it decodes again").toBe("sync");
		drawn.release();
		expect(image.hasAttribute("src")).toBe(false);
		expect(urls.revoked).toEqual(urls.made);
	});

	it("stops a page that left while it decoded, and frees its bytes", async () => {
		const abort = new AbortController();
		decode.mockImplementationOnce(async () => {
			abort.abort();
			throw new DOMException("cancelled", "EncodingError");
		});
		await expect(drawPage(png(2), 1, abort.signal)).rejects.toMatchObject({ name: "AbortError" });
		expect(urls.revoked).toEqual(urls.made);
	});

	it("lets a page that left mid-decode finish decoding before freeing its bytes, since the engine never settles a decode whose src went (LESE-349)", async () => {
		const abort = new AbortController();
		const decoding: { finish?: () => void } = {};
		decode.mockImplementationOnce(function (this: HTMLImageElement) {
			return new Promise<void>((resolve) => {
				decoding.finish = () => {
					if (this.hasAttribute("src")) resolve();
				};
			});
		});
		const drawing = drawPage(png(2), 1, abort.signal).catch((err: Error) => err.name);
		await vi.waitFor(() => expect(decoding.finish).toBeDefined());
		abort.abort();
		expect(urls.revoked, "its bytes stay while it decodes").toEqual([]);
		decoding.finish?.();
		expect(await drawing).toBe("AbortError");
		expect(urls.revoked).toEqual(urls.made);
	});

	it("drops a page that left just as its decode finished, and frees its bytes", async () => {
		const abort = new AbortController();
		decode.mockImplementationOnce(async () => abort.abort());
		await expect(drawPage(png(2), 1, abort.signal)).rejects.toMatchObject({ name: "AbortError" });
		expect(urls.revoked).toEqual(urls.made);
	});

	it("fails a page the engine cannot decode, so it can be tried again", async () => {
		decode.mockRejectedValueOnce(new DOMException("bad", "EncodingError"));
		await expect(drawPage(png(2), 1, new AbortController().signal)).rejects.toThrow(
			"COMIC_PAGE_DECODE",
		);
		expect(urls.revoked).toEqual(urls.made);
	});

	it("draws a page with transparency on a canvas, never as an image", async () => {
		const bitmap = vi.fn(async () => ({ width: 400, height: 600, close: vi.fn() }));
		vi.stubGlobal("createImageBitmap", bitmap);
		vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
			fillRect: vi.fn(),
			drawImage: vi.fn(),
		} as never);
		const drawn = await drawPage(png(6), 0.5, new AbortController().signal);
		expect(drawn.element).toBeInstanceOf(HTMLCanvasElement);
		expect(bitmap).toHaveBeenCalledOnce();
		expect(urls.made).toEqual([]);
	});

	it("draws a thumbnail of an opaque page on a resized canvas, never as the whole image", async () => {
		const bitmap = vi.fn(async () => ({ width: 200, height: 300, close: vi.fn() }));
		vi.stubGlobal("createImageBitmap", bitmap);
		vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
			transferFromImageBitmap: vi.fn(),
		} as never);
		const drawn = await drawPage(png(2), 0.15, new AbortController().signal);
		expect(drawn.element).toBeInstanceOf(HTMLCanvasElement);
		expect(urls.made).toEqual([]);
	});

	it("refuses an image too large to decode before decoding it", async () => {
		await expect(
			drawPage(pngHeader(20_000, 20_000), 0.1, new AbortController().signal),
		).rejects.toThrow("COMIC_PAGE_TOO_LARGE");
		expect(urls.made).toEqual([]);
	});
});
