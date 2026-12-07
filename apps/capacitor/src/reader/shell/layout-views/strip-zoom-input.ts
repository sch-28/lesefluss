import { pageZoomKey } from "../../pages/page-zoom-store";

/**
 * The zoom's input on the strip, which is view only (§17 C10f): a scroll only sideways is a pan
 * of the zoomed strip, not reading; Ctrl + wheel and the zoom keys zoom and never scroll.
 */
export function stripZoomInput(viewport: HTMLElement, sink: { wheel(): void; key(): void }) {
	let seen = { top: viewport.scrollTop, left: viewport.scrollLeft };
	let panned = false;
	const onWheel = (event: WheelEvent) => {
		if (!event.ctrlKey) sink.wheel();
	};
	const onKey = (event: KeyboardEvent) => {
		if (!pageZoomKey(event)) sink.key();
	};
	viewport.addEventListener("wheel", onWheel, { passive: true });
	viewport.addEventListener("keydown", onKey);
	return {
		/** Call on each scroll: true when it moved only sideways. */
		isPan() {
			const was = seen;
			seen = { top: viewport.scrollTop, left: viewport.scrollLeft };
			panned = seen.top === was.top && seen.left !== was.left;
			return panned;
		},
		/** At a scroll's end: true, once, when the last scroll was a pan. */
		endsPan() {
			const was = panned;
			panned = false;
			return was;
		},
		destroy() {
			viewport.removeEventListener("wheel", onWheel);
			viewport.removeEventListener("keydown", onKey);
		},
	};
}
