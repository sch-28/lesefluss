import { isDecodable, pageImageOf } from "@lesefluss/book-import/comic/page-image";
import { isOpaque } from "./bitmap-canvas";
import { abortError, drawImage } from "./comic-draw";
import type { DrawnPage } from "./page-renderer";

/** Whether this engine decodes an `<img>` from a blob before showing it. */
export const canShowImagePages = () =>
	typeof HTMLImageElement === "function" &&
	typeof HTMLImageElement.prototype.decode === "function" &&
	typeof URL.createObjectURL === "function";

/** Below it an `<img>` would hold far more pixels than shown: a thumbnail keeps a resized canvas. */
const IMAGE_MIN_SCALE = 0.25;

/** A whole comic page: an opaque one near fit size as an `<img>`, any other on a canvas. */
export async function drawPage(
	bytes: Uint8Array,
	scale: number,
	signal: AbortSignal,
): Promise<DrawnPage> {
	const image = pageImageOf(bytes);
	if (!image) throw new Error("COMIC_PAGE_NOT_IMAGE");
	if (!isDecodable(image.size)) throw new Error("COMIC_PAGE_TOO_LARGE");
	if (scale < IMAGE_MIN_SCALE || !canShowImagePages() || !isOpaque(bytes, image.type))
		return drawImage(bytes, scale, signal);
	return imagePage(bytes, image.type, scale, signal);
}

/**
 * A whole opaque page as an `<img>`, shown once decoded: the engine decodes it off the main thread
 * at the size shown, faster than a full decode resized to a bitmap. Release frees the bytes.
 */
export async function imagePage(
	bytes: Uint8Array,
	type: string,
	scale: number,
	signal: AbortSignal,
): Promise<DrawnPage> {
	if (signal.aborted) throw abortError();
	const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type }));
	const image = document.createElement("img");
	// Async would let a zoom raster it blank while it decodes larger; decode() below is still off the main thread.
	image.decoding = "sync";
	image.alt = "";
	let isFreed = false;
	const release = () => {
		if (isFreed) return;
		isFreed = true;
		image.removeAttribute("src");
		URL.revokeObjectURL(url);
	};
	image.src = url;
	// No release on abort mid-decode: Chromium never settles a decode() whose src went while
	// the blob still loaded, and the draw would hold its slot for ever (LESE-349).
	try {
		await image.decode();
	} catch {
		release();
		throw signal.aborted ? abortError() : new Error("COMIC_PAGE_DECODE");
	}
	if (signal.aborted) {
		release();
		throw abortError();
	}
	// It holds every pixel and the engine shows it at any size: no scale draws it sharper.
	return { element: image, scale, sharpestAt: 0, release };
}

export type PagePixels = {
	image: HTMLCanvasElement | HTMLImageElement | ImageBitmap;
	width: number;
	height: number;
};

/** A drawn page's pixels; an `<img>` holds the whole image, shown at its scale but never larger. */
export function pixelsOf({ element, scale }: DrawnPage): PagePixels | null {
	if (element instanceof HTMLCanvasElement)
		return { image: element, width: element.width, height: element.height };
	if (!(element instanceof HTMLImageElement)) return null;
	const fit = Math.min(1, scale);
	const width = Math.max(1, Math.floor(element.naturalWidth * fit));
	return { image: element, width, height: Math.max(1, Math.floor(element.naturalHeight * fit)) };
}
