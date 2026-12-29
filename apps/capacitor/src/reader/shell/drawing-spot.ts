import { shownBounds } from "../pages/marks/mark-shapes";
import type { PageDrawing } from "../pages/marks/page-drawing";
import type { PageRenderer } from "../pages/page-renderer";

/** How far down the page as shown its topmost drawing starts. */
export async function drawingSpot(drawing: PageDrawing, pages: PageRenderer | null, page: number) {
	const tops = drawing.marks.marksOn(page).map((mark) => shownBounds(mark, drawing.rotation).top);
	const top = Math.min(1, ...tops);
	if (!pages?.cropOf) return top;
	// A page's crop is known only once it is measured.
	await pages.measure(page).catch(() => null);
	const crop = pages.cropOf(page);
	return crop ? Math.min(1, Math.max(0, (top - crop.y) / crop.height)) : top;
}
