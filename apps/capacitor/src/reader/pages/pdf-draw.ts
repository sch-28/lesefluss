import type { PDFPageProxy } from "pdfjs-dist";
import type { PageRect } from "./page-content";
import type { DrawnArea, DrawnPage } from "./page-renderer";

const abortError = () => new DOMException("Aborted", "AbortError");
const WHOLE: PageRect = { x: 0, y: 0, width: 1, height: 1 };

/** Draws `page` into a fresh canvas, cancelling the render once `signal` aborts. */
export const drawPage = (
	page: PDFPageProxy,
	scale: number,
	signal: AbortSignal,
): Promise<DrawnPage> => drawPageArea(page, scale, WHOLE, signal);

/** Draws the part `area` of `page` at `scale` into a canvas of that part's size alone. */
export async function drawPageArea(
	page: PDFPageProxy,
	scale: number,
	area: PageRect,
	signal: AbortSignal,
): Promise<DrawnArea> {
	if (signal.aborted) throw abortError();
	const viewport = page.getViewport({ scale });
	const left = Math.floor(area.x * viewport.width);
	const top = Math.floor(area.y * viewport.height);
	const right = Math.min(viewport.width, Math.ceil((area.x + area.width) * viewport.width));
	const bottom = Math.min(viewport.height, Math.ceil((area.y + area.height) * viewport.height));
	const canvas = document.createElement("canvas");
	canvas.width = Math.max(1, Math.floor(right - left));
	canvas.height = Math.max(1, Math.floor(bottom - top));
	// Zeroing the size frees the bitmap now; a dropped canvas waits for the GC.
	const release = () => {
		canvas.width = 0;
		canvas.height = 0;
	};
	const task = page.render({
		canvas,
		viewport,
		transform: left || top ? [1, 0, 0, 1, -left, -top] : undefined,
		// ui-rules-allow: hex-colour -- pdf.js paints the page ground; a page is white in every theme
		background: "#ffffff",
	});
	const cancel = () => task.cancel();
	signal.addEventListener("abort", cancel, { once: true });
	try {
		await task.promise;
	} catch (err) {
		release();
		throw signal.aborted ? abortError() : err;
	} finally {
		signal.removeEventListener("abort", cancel);
		page.cleanup();
	}
	const drawnArea = {
		x: left / viewport.width,
		y: top / viewport.height,
		width: canvas.width / viewport.width,
		height: canvas.height / viewport.height,
	};
	return { element: canvas, scale, release, area: drawnArea };
}
