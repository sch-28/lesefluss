import { type RefObject, useEffect, useRef } from "react";
import { type Point, ZOOM_MIN, type ZoomFrame } from "./page-zoom";
import { type Pinch, pinchOf, pinchStep, wheelZoom } from "./page-zoom-gestures";
import type { PageZoomStore } from "./page-zoom-store";
import { stripScrollWatch } from "./strip-scroll-watch";
import { touchTargets } from "./touch-targets";
import type { StripLaidZoom } from "./use-strip-laid-zoom";

/**
 * Pinch and Ctrl + wheel on the strip, zooming the store at the fingers or the pointer and
 * holding the strip's layout until they lift or rest. Returns the one-finger scroll watch.
 */
export function useStripPinch(
	host: RefObject<HTMLDivElement | null>,
	zoom: PageZoomStore,
	frameRef: RefObject<ZoomFrame | null>,
	laidZoomRef: RefObject<StripLaidZoom>,
	local: (at: Point) => Point,
	/** The store set from the strip's scroll before a zoom starts. */
	sync: () => void,
) {
	const scrollWatch = useRef<ReturnType<typeof stripScrollWatch> | null>(null);
	// biome-ignore lint/correctness/useExhaustiveDependencies: local and sync read refs only
	useEffect(() => {
		const el = host.current;
		if (!el) return;
		let pinch: Pinch | null = null;
		const pointOf = (touch: Touch) => ({ x: touch.clientX, y: touch.clientY });
		const twoFingers = (event: TouchEvent) =>
			event.touches.length >= 2
				? pinchOf(pointOf(event.touches[0]), pointOf(event.touches[1]))
				: null;
		const scroll = stripScrollWatch(el);
		scrollWatch.current = scroll;
		const onMove = (event: TouchEvent) => {
			scroll.move(event);
			const next = twoFingers(event);
			const at = frameRef.current;
			if (!next || !pinch || !at) return;
			if (event.cancelable) event.preventDefault();
			const step = pinchStep(zoom.get(), at, pinch, next, local(next.mid));
			// At fit two fingers that do not spread move nothing: a pan there would be a scroll no re-aim follows.
			if (step.zoom > ZOOM_MIN || zoom.get().zoom > ZOOM_MIN) zoom.set(step);
			pinch = next;
		};
		const onEnd = (event: TouchEvent) => {
			scroll.end(event);
			if (!pinch) return;
			pinch = twoFingers(event);
			if (!pinch) laidZoomRef.current.lift();
		};
		const fingers = touchTargets(el, onMove, onEnd);
		const onStart = (event: TouchEvent) => {
			fingers.follow(event);
			// A fresh touch while a pinch is still on: that pinch's end never came, so it lays out now.
			if (pinch && event.touches.length === event.changedTouches.length) {
				pinch = null;
				laidZoomRef.current.lift();
			}
			scroll.start(event);
			const next = twoFingers(event);
			// A finger added once one finger has scrolled: the browser owns the moves, and a zoom under its scroll would fight it.
			if (!next || scroll.scrolledAlone()) return;
			if (!pinch) {
				sync();
				laidZoomRef.current.hold();
			}
			pinch = next;
		};
		const onWheel = (event: WheelEvent) => {
			const at = frameRef.current;
			if (!event.ctrlKey || !at) return;
			event.preventDefault();
			sync();
			laidZoomRef.current.holdForWheel();
			zoom.set(
				wheelZoom(zoom.get(), at, event.deltaY, local({ x: event.clientX, y: event.clientY })),
			);
		};
		el.addEventListener("touchstart", onStart, { passive: true });
		const stopFollowing = fingers.listen();
		el.addEventListener("wheel", onWheel, { passive: false });
		return () => {
			stopFollowing();
			el.removeEventListener("touchstart", onStart);
			el.removeEventListener("wheel", onWheel);
		};
	}, [host, zoom]);
	return scrollWatch;
}
