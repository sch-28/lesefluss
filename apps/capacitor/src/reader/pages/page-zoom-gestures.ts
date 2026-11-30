import { type PageZoom, panBy, type ZoomFrame, zoomAt } from "./page-zoom";

type Point = { x: number; y: number };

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
	const zoomed = zoomAt(state, frame, state.zoom * scale, focal);
	return panBy(zoomed, frame, { x: was.mid.x - next.mid.x, y: was.mid.y - next.mid.y });
}

/** Ctrl + wheel, a trackpad's pinch: zoomed at the pointer (`focal`, box px). */
export const wheelZoom = (state: PageZoom, frame: ZoomFrame, deltaY: number, focal: Point) =>
	zoomAt(state, frame, state.zoom * Math.exp(-deltaY / 200), focal);
