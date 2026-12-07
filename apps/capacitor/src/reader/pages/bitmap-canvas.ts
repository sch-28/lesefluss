/** A canvas of `bitmap`'s size showing it, and how to free its pixels; a page that may be transparent lies on white. */
export function canvasOf(bitmap: ImageBitmap, isOpaque: boolean) {
	const canvas = document.createElement("canvas");
	canvas.width = bitmap.width;
	canvas.height = bitmap.height;
	return { canvas, release: isOpaque ? showBitmap(canvas, bitmap) : paintOnWhite(canvas, bitmap) };
}

/** Hands the bitmap to the canvas without a copy on the main thread, which a large page's redraw on zoom would stall. */
function showBitmap(canvas: HTMLCanvasElement, bitmap: ImageBitmap) {
	const ctx = canvas.getContext("bitmaprenderer");
	if (!ctx) throw new Error("COMIC_PAGE_NO_CANVAS");
	ctx.transferFromImageBitmap(bitmap);
	return () => {
		// Shrunk first: a null transfer fills a transparent bitmap of the canvas's size, 75 ms at 6x CPU for a large page (LESE-344).
		canvas.width = 0;
		canvas.height = 0;
		ctx.transferFromImageBitmap(null);
	};
}

function paintOnWhite(canvas: HTMLCanvasElement, bitmap: ImageBitmap) {
	const ctx = canvas.getContext("2d");
	if (!ctx) throw new Error("COMIC_PAGE_NO_CANVAS");
	// ui-rules-allow: hex-colour -- a transparent page lies on white paper in every theme, as a PDF page does
	ctx.fillStyle = "#ffffff";
	ctx.fillRect(0, 0, canvas.width, canvas.height);
	ctx.drawImage(bitmap, 0, 0);
	return () => {
		canvas.width = 0;
		canvas.height = 0;
	};
}

const PNG_COLOUR_TYPE_AT = 25;
const PNG_GREY = 0;
const PNG_RGB = 2;

/** Opaque by its header: a JPEG, or a PNG without an alpha channel and without a transparent colour (tRNS before IDAT). */
export function isOpaque(bytes: Uint8Array, type: string): boolean {
	if (type === "image/jpeg") return true;
	if (type !== "image/png" || bytes.length <= PNG_COLOUR_TYPE_AT) return false;
	const colour = bytes[PNG_COLOUR_TYPE_AT];
	if (colour !== PNG_GREY && colour !== PNG_RGB) return false;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const nameAt = (at: number) => String.fromCharCode(...bytes.subarray(at + 4, at + 8));
	for (let at = 8; at + 8 <= bytes.length; at += 12 + view.getUint32(at)) {
		const name = nameAt(at);
		if (name === "tRNS") return false;
		if (name === "IDAT") return true;
	}
	return true;
}
