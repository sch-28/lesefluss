import type { PageRotation } from "@lesefluss/core";
import { abortError } from "./comic-draw";
import { decodeBitmap } from "./decode-bitmap";
import { pixelsOf } from "./image-page";
import type { DrawnPage } from "./page-renderer";
import { turnedCanvas, turnedOnto } from "./rotated-canvas";

/**
 * `drawn` turned clockwise, `drawn` freed; null when it is no picture. A page shown as an `<img>`
 * is resized to its shown size in the decode worker first: drawn from the `<img>` onto the
 * canvas, the main thread would resize the whole image (LESE-351).
 */
export async function turnedPage(
	drawn: DrawnPage,
	rotation: PageRotation,
	signal: AbortSignal,
): Promise<DrawnPage | null> {
	const source = pixelsOf(drawn);
	if (!(source?.image instanceof HTMLImageElement)) return turnedCanvas(drawn, rotation);
	try {
		const blob = await (await fetch(source.image.src)).blob();
		const bitmap = await decodeBitmap(blob, {
			resizeWidth: source.width,
			resizeHeight: source.height,
			resizeQuality: "high",
		});
		try {
			if (signal.aborted) throw abortError();
			return turnedOnto({ ...source, image: bitmap }, drawn, rotation);
		} finally {
			bitmap.close();
		}
	} finally {
		drawn.release();
	}
}
