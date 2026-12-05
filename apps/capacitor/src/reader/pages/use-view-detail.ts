import type { ShownPart } from "./layout/shown-parts";
import { detailWishes, type ShownPage } from "./page-detail";
import type { PageRenderer } from "./page-renderer";
import { offsetOf, type PageZoom, ZOOM_FIT, type ZoomFrame } from "./page-zoom";
import type { LaidZoom } from "./use-laid-zoom";
import { usePageDetail } from "./use-page-detail";

/**
 * The zoomed page view's sharp details: what is on screen whenever no pinch, drag, glide or
 * Ctrl + wheel is moving it, none at fit.
 */
export function useViewDetail(
	renderer: PageRenderer,
	parts: readonly ShownPart[],
	frame: ZoomFrame | null,
	zoomed: PageZoom,
	{ isHeld }: Pick<LaidZoom, "isHeld">,
) {
	let wishes = null;
	if (!isHeld) {
		const offset = frame && offsetOf(zoomed, frame);
		const shown: ShownPage[] = [];
		for (const part of parts) {
			const size = renderer.size(part.index);
			if (!size || !offset) continue;
			const box = { x: offset.x + part.x * zoomed.zoom, y: offset.y };
			shown.push({
				index: part.index,
				size,
				box: { ...box, width: part.width * zoomed.zoom, height: part.height * zoomed.zoom },
			});
		}
		const dpr = typeof window === "undefined" ? 1 : window.devicePixelRatio;
		wishes =
			frame && zoomed.zoom > ZOOM_FIT
				? detailWishes(shown, frame.box, dpr, renderer.sharpestAt)
				: [];
	}
	return usePageDetail(renderer, wishes);
}
