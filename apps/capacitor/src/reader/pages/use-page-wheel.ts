import { type RefObject, useEffect } from "react";
import { type Point, panBy } from "./page-zoom";
import type { PageZoomStore } from "./page-zoom-store";
import { heldWheelZoom } from "./page-zoom-wheel";
import type { ZoomHold } from "./use-laid-zoom";

/** The wheel pans a page larger than the view; Ctrl + wheel, a trackpad's pinch too, zooms at the pointer. */
export function usePageWheel(
	host: RefObject<HTMLElement | null>,
	zoom: PageZoomStore,
	hold: ZoomHold | undefined,
	/** A client point in the box the page is laid out in. */
	local: (at: Point) => Point,
) {
	useEffect(() => {
		const el = host.current;
		if (!el) return;
		const wheel = (event: WheelEvent) => {
			const frame = zoom.frame();
			if (!frame) return;
			const state = zoom.get();
			if (event.ctrlKey) {
				const focal = local({ x: event.clientX, y: event.clientY });
				zoom.set(heldWheelZoom(hold, state, frame, event, focal));
			} else {
				hold?.holdForWheel();
				zoom.set(panBy(state, frame, { x: event.deltaX, y: event.deltaY }));
			}
			if (zoom.get() !== state || event.ctrlKey) event.preventDefault();
		};
		el.addEventListener("wheel", wheel, { passive: false });
		return () => el.removeEventListener("wheel", wheel);
	});
}
