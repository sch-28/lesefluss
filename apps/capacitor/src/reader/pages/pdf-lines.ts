import { pageTextLines } from "@lesefluss/book-import/parsers/pdf";
import type { PDFPageProxy } from "pdfjs-dist";
import type { MeasureChars } from "./char-widths";
import { pageRun } from "./glyph-advances";
import { glyphExtent } from "./glyph-extent";
import { fontScales } from "./leader-dots";
import type { PageLine, PageRect } from "./page-content";

/** A page's text lines with their box as fractions of the page's height, top first. */
export async function linesOfPage(page: PDFPageProxy, measure?: MeasureChars): Promise<PageLine[]> {
	const viewport = page.getViewport({ scale: 1 });
	const { items, styles } = await page.getTextContent();
	const lines = pageTextLines(items);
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
	const scales = fontScales(lines, styles, measure);
	return lines.map(({ y, height, text, runs }) => {
		const baseline = viewport.convertToViewportPoint(0, y)[1] / viewport.height;
		const { ascent, descent } = glyphExtent(runs, styles);
		return {
			top: Math.max(0, baseline - height / viewport.height),
			bottom: baseline,
			text,
			runs: runs.map((run) => {
				const box = rectOf(run.x, y - descent * height, run.width, (ascent + descent) * height);
				const shown = pageRun(run, box, styles, measure, (scales.get(run.font) ?? 0) * height);
				return run.spaced ? { ...shown, spaced: true } : shown;
			}),
		};
	});
}
