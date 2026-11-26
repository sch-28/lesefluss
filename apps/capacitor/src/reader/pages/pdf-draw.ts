import type { PDFPageProxy } from "pdfjs-dist";
import type { DrawnPage } from "./page-renderer";

const abortError = () => new DOMException("Aborted", "AbortError");

/** Draws `page` into a fresh canvas, cancelling the render once `signal` aborts. */
export async function drawPage(
	page: PDFPageProxy,
	scale: number,
	signal: AbortSignal,
): Promise<DrawnPage> {
	if (signal.aborted) throw abortError();
	const viewport = page.getViewport({ scale });
	const canvas = document.createElement("canvas");
	canvas.width = Math.max(1, Math.floor(viewport.width));
	canvas.height = Math.max(1, Math.floor(viewport.height));
	// Zeroing the size frees the bitmap now; a dropped canvas waits for the GC.
	const release = () => {
		canvas.width = 0;
		canvas.height = 0;
	};
	// ui-rules-allow: hex-colour -- pdf.js paints the page ground; a page is white in every theme
	const task = page.render({ canvas, viewport, background: "#ffffff" });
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
	return { element: canvas, scale, release };
}
