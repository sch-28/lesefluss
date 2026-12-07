import { EDGE_PX } from "./word-selection";

/** Px per frame at the edge's outer line and past it; less inside the edge band. */
const EDGE_SCROLL_MAX_PX = 20;

export type EdgeScroll = {
	/** The mouse selection drag is at `x, y`. */
	dragAt(x: number, y: number): void;
	stop(): void;
};

/**
 * Scrolls by frames while a mouse selection drag is held in the top or bottom edge band of
 * `target`, and moves the selection's end to the edge line after each step. Only after the
 * drag moved towards that edge by more than `movePx`: a word picked under the edge must not scroll.
 */
export function createEdgeScroll(
	target: HTMLElement,
	fromY: () => number,
	movePx: number,
	scroll: (dy: number) => void,
	dragTo: (x: number, y: number) => void,
): EdgeScroll {
	const view = target.ownerDocument.defaultView ?? window;
	let point = { x: 0, y: 0 };
	let frame: number | null = null;
	const depth = (box: DOMRect, y: number) => {
		if (y < box.top + EDGE_PX && y < fromY() - movePx)
			return Math.max(y - (box.top + EDGE_PX), -EDGE_PX);
		if (y > box.bottom - EDGE_PX && y > fromY() + movePx)
			return Math.min(y - (box.bottom - EDGE_PX), EDGE_PX);
		return 0;
	};
	const step = () => {
		frame = null;
		const box = target.getBoundingClientRect();
		const into = depth(box, point.y);
		if (into === 0) return;
		scroll(Math.round((into / EDGE_PX) * EDGE_SCROLL_MAX_PX) || Math.sign(into));
		dragTo(point.x, Math.min(Math.max(point.y, box.top + 1), box.bottom - 1));
		frame = view.requestAnimationFrame(step);
	};
	return {
		dragAt(x, y) {
			point = { x, y };
			if (frame === null) frame = view.requestAnimationFrame(step);
		},
		stop() {
			if (frame !== null) view.cancelAnimationFrame(frame);
			frame = null;
		},
	};
}
