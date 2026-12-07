import { type RefObject, useEffect, useRef } from "react";
import { type Point, ZOOM_FIT, type ZoomFrame } from "./page-zoom";
import { type Pinch, pinchStep } from "./page-zoom-gestures";
import type { PageZoomStore } from "./page-zoom-store";
import { heldWheelZoom } from "./page-zoom-wheel";
import { stripScrollWatch } from "./strip-scroll-watch";
import { type Fingers, firstTwo, pinchBy } from "./touch-fingers";
import type { ZoomHold } from "./use-laid-zoom";

/**
 * Pinch and Ctrl + wheel on the strip, zooming the store at the fingers or the pointer and
 * holding the strip's layout until they lift or rest. The pages under the strip take no
 * pointer, so every touch targets the strip itself and its moves keep coming while pages are
 * swapped beneath it (LESE-345); a pinch follows its two fingers by identifier, whatever other
 * finger lands. Returns the one-finger scroll watch.
 */
export function useStripPinch(
	host: RefObject<HTMLDivElement | null>,
	zoom: PageZoomStore,
	frameRef: RefObject<ZoomFrame | null>,
	holdRef: RefObject<ZoomHold>,
	local: (at: Point) => Point,
	/** The store set from the strip's scroll before a zoom starts. */
	sync: () => void,
) {
	const scrollWatch = useRef<ReturnType<typeof stripScrollWatch> | null>(null);
	// biome-ignore lint/correctness/useExhaustiveDependencies: local and sync read refs only
	useEffect(() => {
		const el = host.current;
		if (!el) return;
		let pinch: { fingers: Fingers; at: Pinch } | null = null;
		const scroll = stripScrollWatch(el);
		scrollWatch.current = scroll;
		const pinchFrom = (event: TouchEvent) => {
			const fingers = firstTwo(event);
			const at = fingers && pinchBy(event, fingers);
			return fingers && at ? { fingers, at } : null;
		};
		const onStart = (event: TouchEvent) => {
			// A fresh touch while a pinch is still on: that pinch's end never came, so it lays out now.
			if (pinch && event.touches.length === event.changedTouches.length) {
				pinch = null;
				holdRef.current.lift();
			}
			scroll.start(event);
			// A finger added once one finger has scrolled: the browser owns the moves, and a zoom under its scroll would fight it.
			if (pinch || event.touches.length < 2 || scroll.scrolledAlone()) return;
			pinch = pinchFrom(event);
			if (!pinch) return;
			sync();
			holdRef.current.hold();
		};
		const onMove = (event: TouchEvent) => {
			scroll.move(event);
			const at = frameRef.current;
			const next = pinch && pinchBy(event, pinch.fingers);
			if (!pinch || !next || !at) return;
			if (event.cancelable) event.preventDefault();
			const step = pinchStep(zoom.get(), at, pinch.at, next, local(next.mid));
			// At fit two fingers that do not spread move nothing: a pan there would be a scroll no re-aim follows.
			if (step.zoom !== ZOOM_FIT || zoom.get().zoom !== ZOOM_FIT) zoom.set(step);
			pinch.at = next;
		};
		const onEnd = (event: TouchEvent) => {
			scroll.end(event);
			if (!pinch || pinchBy(event, pinch.fingers)) return;
			const mid = pinch.at.mid;
			pinch = pinchFrom(event);
			if (!pinch) holdRef.current.lift(local(mid));
		};
		const onWheel = (event: WheelEvent) => {
			const at = frameRef.current;
			if (!event.ctrlKey || !at) return;
			event.preventDefault();
			sync();
			const focal = local({ x: event.clientX, y: event.clientY });
			zoom.set(heldWheelZoom(holdRef.current, zoom.get(), at, event, focal));
		};
		el.addEventListener("touchstart", onStart, { passive: true });
		// Not passive from the start: Chrome fixes at the touch's start whether its moves can be cancelled.
		el.addEventListener("touchmove", onMove, { passive: false });
		el.addEventListener("touchend", onEnd);
		el.addEventListener("touchcancel", onEnd);
		el.addEventListener("wheel", onWheel, { passive: false });
		return () => {
			el.removeEventListener("touchstart", onStart);
			el.removeEventListener("touchmove", onMove);
			el.removeEventListener("touchend", onEnd);
			el.removeEventListener("touchcancel", onEnd);
			el.removeEventListener("wheel", onWheel);
		};
	}, [host, zoom]);
	return scrollWatch;
}
