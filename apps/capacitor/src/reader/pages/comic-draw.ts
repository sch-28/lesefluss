import { isDecodable, pageImageOf } from "@lesefluss/book-import/comic/page-image";
import type { DrawnPage } from "./page-renderer";

export const abortError = () => new DOMException("Aborted", "AbortError");

/**
 * Decode one page into a canvas `scale` times its size, never larger than the
 * image itself; the page keeps the asked `scale`, which the scheduler compares
 * to know it is drawn. The bytes must be an image by their own header, of a
 * size the decoder can hold.
 */
export async function drawImage(
	bytes: Uint8Array,
	scale: number,
	signal: AbortSignal,
): Promise<DrawnPage> {
	const image = pageImageOf(bytes);
	if (!image) throw new Error("COMIC_PAGE_NOT_IMAGE");
	if (!isDecodable(image.size)) throw new Error("COMIC_PAGE_TOO_LARGE");
	const fit = Math.min(1, scale);
	const width = Math.max(1, Math.floor(image.size.width * fit));
	const height = Math.max(1, Math.floor(image.size.height * fit));
	const blob = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: image.type });
	const bitmap = await createImageBitmap(
		blob,
		fit < 1 ? { resizeWidth: width, resizeHeight: height, resizeQuality: "high" } : undefined,
	);
	try {
		if (signal.aborted) throw abortError();
		const canvas = document.createElement("canvas");
		canvas.width = bitmap.width;
		canvas.height = bitmap.height;
		const ctx = canvas.getContext("2d");
		if (!ctx) throw new Error("COMIC_PAGE_NO_CANVAS");
		// ui-rules-allow: hex-colour -- a transparent page lies on white paper in every theme, as a PDF page does
		ctx.fillStyle = "#ffffff";
		ctx.fillRect(0, 0, canvas.width, canvas.height);
		ctx.drawImage(bitmap, 0, 0);
		const release = () => {
			canvas.width = 0;
			canvas.height = 0;
		};
		return { element: canvas, scale, release };
	} finally {
		bitmap.close();
	}
}
