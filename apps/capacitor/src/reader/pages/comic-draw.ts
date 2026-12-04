import { isDecodable, pageImageOf } from "@lesefluss/book-import/comic/page-image";
import { canvasOf, isOpaque } from "./bitmap-canvas";
import { decodeBitmap } from "./decode-bitmap";
import type { PageRect } from "./page-content";
import type { DrawnArea } from "./page-renderer";

export const abortError = () => new DOMException("Aborted", "AbortError");
const WHOLE: PageRect = { x: 0, y: 0, width: 1, height: 1 };

/**
 * Decode the part `area` of one page (the whole page if absent) into a canvas `scale`
 * times its size, never larger than the image itself; the page keeps the asked `scale`,
 * which the scheduler compares to know it is drawn. The bytes must be an image by their
 * own header, of a size the decoder can hold.
 */
export async function drawImage(
	bytes: Uint8Array,
	scale: number,
	signal: AbortSignal,
	area: PageRect = WHOLE,
): Promise<DrawnArea> {
	const image = pageImageOf(bytes);
	if (!image) throw new Error("COMIC_PAGE_NOT_IMAGE");
	if (!isDecodable(image.size)) throw new Error("COMIC_PAGE_TOO_LARGE");
	const fit = Math.min(1, scale);
	const { width: imageWidth, height: imageHeight } = image.size;
	const left = Math.floor(area.x * imageWidth);
	const top = Math.floor(area.y * imageHeight);
	const cropWidth = Math.max(
		1,
		Math.min(imageWidth, Math.ceil((area.x + area.width) * imageWidth)) - left,
	);
	const cropHeight = Math.max(
		1,
		Math.min(imageHeight, Math.ceil((area.y + area.height) * imageHeight)) - top,
	);
	const isWhole = cropWidth === imageWidth && cropHeight === imageHeight;
	const width = Math.max(1, Math.floor(cropWidth * fit));
	const height = Math.max(1, Math.floor(cropHeight * fit));
	const blob = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: image.type });
	const bitmap = await decodeBitmap(
		blob,
		fit < 1 ? { resizeWidth: width, resizeHeight: height, resizeQuality: "high" } : undefined,
		isWhole ? undefined : { x: left, y: top, width: cropWidth, height: cropHeight },
	);
	try {
		if (signal.aborted) throw abortError();
		const { canvas, release } = canvasOf(bitmap, isOpaque(bytes, image.type));
		const drawn = {
			x: left / imageWidth,
			y: top / imageHeight,
			width: cropWidth / imageWidth,
			height: cropHeight / imageHeight,
		};
		return { element: canvas, scale, sharpestAt: 1, release, area: drawn };
	} finally {
		bitmap.close();
	}
}
