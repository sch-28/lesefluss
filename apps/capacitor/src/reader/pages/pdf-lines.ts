import { pageTextLines } from "@lesefluss/book-import/parsers/pdf";
import type { PDFPageProxy } from "pdfjs-dist";
import type { PageLine, PageRect } from "./page-content";

/** A page's text lines with their box as fractions of the page's height, top first. */
export async function linesOfPage(page: PDFPageProxy): Promise<PageLine[]> {
	const viewport = page.getViewport({ scale: 1 });
	const lines = pageTextLines((await page.getTextContent()).items);
	const rectOf = (x: number, y: number, width: number, height: number): PageRect => {
		const [x1, y1] = viewport.convertToViewportPoint(x, y);
		const [x2, y2] = viewport.convertToViewportPoint(x + width, y + height);
		return {
			x: Math.min(x1, x2) / viewport.width,
			y: Math.min(y1, y2) / viewport.height,
			width: Math.abs(x2 - x1) / viewport.width,
			height: Math.abs(y2 - y1) / viewport.height,
		};
	};
	return lines.map(({ y, height, text, runs }) => {
		const baseline = viewport.convertToViewportPoint(0, y)[1] / viewport.height;
		return {
			top: Math.max(0, baseline - height / viewport.height),
			bottom: baseline,
			text,
			runs: runs.map((run) => ({ text: run.text, rect: rectOf(run.x, y, run.width, height) })),
		};
	});
}
