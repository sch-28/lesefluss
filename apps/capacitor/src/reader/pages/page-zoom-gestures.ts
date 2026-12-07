import { type PageZoom, type Point, panBy, ZOOM_FIT, type ZoomFrame, zoomAt } from "./page-zoom";

export const DOUBLE_TAP_ZOOM = 2;

export type Pinch = { distance: number; mid: Point };

export function pinchOf(a: Point, b: Point): Pinch {
	return {
		distance: Math.hypot(a.x - b.x, a.y - b.y),
		mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
	};
}

/** One move of two fingers from `was` to `next`: zoomed as they spread, at their midpoint (`focal`, box px), and panned as it moved. */
export function pinchStep(
	state: PageZoom,
	frame: ZoomFrame,
	was: Pinch,
	next: Pinch,
	focal: Point,
): PageZoom {
	const scale = was.distance > 0 ? next.distance / was.distance : 1;
	// Fingers never zoom out past fit; a zoom already below fit stays where it is.
	const floor = Math.min(ZOOM_FIT, state.zoom);
	const zoomed = zoomAt(state, frame, Math.max(floor, state.zoom * scale), focal);
	return panBy(zoomed, frame, { x: was.mid.x - next.mid.x, y: was.mid.y - next.mid.y });
}

/** A double tap: from 100 % to 200 % at the finger, from any other zoom back to 100 %. */
export const doubleTapZoom = (state: PageZoom, frame: ZoomFrame, focal: Point) =>
	zoomAt(state, frame, state.zoom === ZOOM_FIT ? DOUBLE_TAP_ZOOM : ZOOM_FIT, focal);
