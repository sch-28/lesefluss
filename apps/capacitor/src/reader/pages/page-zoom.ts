import type { PageSize } from "./page-renderer";

export const ZOOM_FIT = 1;
export const ZOOM_MIN = 0.5;
export const ZOOM_MAX = 5;
export const ZOOM_STEP = 0.25;
/** A forward tap on a zoomed page moves this much of the view on, so a line at the edge shows twice. */
const TAP_PAN = 0.9;
const EDGE_PX = 1;

/**
 * How far a page is zoomed and which point of it sits in the view's centre, as fractions of the
 * page. Fractions, not pixels, so a resize, a rotation or a new fit keeps the same place in view.
 */
export type PageZoom = { zoom: number; centre: { x: number; y: number } };

/** The page at 100 % (its fitted size), the box it is shown in, and how much of the box's end a bar covers. */
export type ZoomFrame = { base: PageSize; box: PageSize; foot?: number };

export type Point = { x: number; y: number };

export type Direction = "ltr" | "rtl";

export const FIT_ZOOM: PageZoom = { zoom: ZOOM_FIT, centre: { x: 0, y: 0 } };

export const clampZoom = (zoom: number) =>
	Number.isFinite(zoom) ? Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom)) : ZOOM_FIT;

/** One step of the − and + buttons and keys, onto the 25 % grid. */
export const stepZoom = (zoom: number, by: 1 | -1) =>
	clampZoom(Math.round((zoom + by * ZOOM_STEP) / ZOOM_STEP) * ZOOM_STEP);

export const zoomPercent = (zoom: number) => `${Math.round(zoom * 100)}%`;

const contentOf = ({ base }: ZoomFrame, zoom: number) => ({
	width: base.width * zoom,
	height: base.height * zoom,
});

export function maxPan(frame: ZoomFrame, zoom: number): Point {
	const content = contentOf(frame, zoom);
	return {
		x: Math.max(0, content.width - frame.box.width),
		y: Math.max(0, content.height + (frame.foot ?? 0) - frame.box.height),
	};
}

/** Where a page smaller than the box starts in it: centred, or higher where a covered foot asks for it. */
function insetOf({ box, foot = 0 }: ZoomFrame, content: PageSize): Point {
	const spare = box.height - content.height;
	return {
		x: Math.max(0, (box.width - content.width) / 2),
		y: Math.max(0, Math.min(spare / 2, spare - foot)),
	};
}

const clampTo = (value: number, max: number) => Math.min(max, Math.max(0, value));

/** The view's top-left inside the zoomed page, in CSS px. */
export function panOf({ zoom, centre }: PageZoom, frame: ZoomFrame): Point {
	const content = contentOf(frame, zoom);
	const max = maxPan(frame, zoom);
	return {
		x: clampTo(centre.x * content.width - frame.box.width / 2, max.x),
		y: clampTo(centre.y * content.height - frame.box.height / 2, max.y),
	};
}

/** Where the zoomed page's top-left sits in the box: centred while smaller, else moved by the pan. */
export function offsetOf(state: PageZoom, frame: ZoomFrame): Point {
	const content = contentOf(frame, state.zoom);
	const pan = panOf(state, frame);
	const inset = insetOf(frame, content);
	return { x: inset.x - pan.x, y: inset.y - pan.y };
}

export function withPan(zoom: number, frame: ZoomFrame, pan: Point): PageZoom {
	const content = contentOf(frame, zoom);
	const max = maxPan(frame, zoom);
	const centreOf = (at: number, limit: number, box: number, size: number) =>
		size > 0 ? (clampTo(at, limit) + box / 2) / size : 0;
	return {
		zoom,
		centre: {
			x: centreOf(pan.x, max.x, frame.box.width, content.width),
			y: centreOf(pan.y, max.y, frame.box.height, content.height),
		},
	};
}

export const panBy = (state: PageZoom, frame: ZoomFrame, by: Point) => {
	const pan = panOf(state, frame);
	return withPan(state.zoom, frame, { x: pan.x + by.x, y: pan.y + by.y });
};

/**
 * Zoomed to `zoom` with the page's point under `focal` (box px; the centre if absent) kept there:
 * every zoom's one anchor, measured on `state`, the layout before the step.
 */
export function zoomAt(state: PageZoom, frame: ZoomFrame, zoom: number, focal?: Point): PageZoom {
	const to = clampZoom(zoom);
	const at = focal ?? { x: frame.box.width / 2, y: frame.box.height / 2 };
	const from = offsetOf(state, frame);
	const fraction = {
		x: (at.x - from.x) / contentOf(frame, state.zoom).width,
		y: (at.y - from.y) / contentOf(frame, state.zoom).height,
	};
	const content = contentOf(frame, to);
	const inset = insetOf(frame, content);
	return withPan(to, frame, {
		x: fraction.x * content.width - (at.x - inset.x),
		y: fraction.y * content.height - (at.y - inset.y),
	});
}

/**
 * A pinch or Ctrl + wheel that ends this close to fit lands on fit: a pinch out by feel stops
 * at 102-110 %, and the few px of sideways room left wobble the page as it scrolls (LESE-350).
 */
export const SNAP_TO_FIT_BELOW = 1.15;

/** Where a pinch or Ctrl + wheel ending on `state` settles: fit, with the point under `focal` kept, when near it. */
export const settleNearFit = (state: PageZoom, frame: ZoomFrame, focal?: Point): PageZoom =>
	state.zoom > ZOOM_FIT && state.zoom < SNAP_TO_FIT_BELOW
		? zoomAt(state, frame, ZOOM_FIT, focal)
		: state;

/** A page just turned to keeps the zoom and starts at its top corner on the reading side. */
export const atStart = (state: PageZoom, direction: Direction): PageZoom => ({
	zoom: state.zoom,
	centre: { x: direction === "rtl" ? 1 : 0, y: 0 },
});

/** Whether the page can move no further toward `side` (1 the reading direction's end, -1 its start). */
export function isAtEdge(state: PageZoom, frame: ZoomFrame, side: 1 | -1, direction: Direction) {
	const pan = panOf(state, frame).x;
	const max = maxPan(frame, state.zoom).x;
	const towardEnd = direction === "rtl" ? side === -1 : side === 1;
	return towardEnd ? pan >= max - EDGE_PX : pan <= EDGE_PX;
}

/**
 * Where a side tap moves a zoomed page before it turns: down the column, then to the next column's
 * top; null once there is no more page that way, and the tap turns.
 */
export function tapStep(
	state: PageZoom,
	frame: ZoomFrame,
	by: 1 | -1,
	direction: Direction,
): PageZoom | null {
	const pan = panOf(state, frame);
	const max = maxPan(frame, state.zoom);
	const down = frame.box.height * TAP_PAN * by;
	if (by === 1 ? pan.y < max.y - EDGE_PX : pan.y > EDGE_PX)
		return withPan(state.zoom, frame, { x: pan.x, y: pan.y + down });
	const across = frame.box.width * TAP_PAN * (direction === "rtl" ? -by : by);
	const x = clampTo(pan.x + across, max.x);
	if (Math.abs(x - pan.x) <= EDGE_PX) return null;
	return withPan(state.zoom, frame, { x, y: by === 1 ? 0 : max.y });
}
