import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { doubleTapZoom, panOf, withPan, ZOOM_MIN, type ZoomFrame } from "./page-zoom";
import { type Pinch, pinchOf, pinchStep, wheelZoom } from "./page-zoom-gestures";
import { type PageZoomStore, usePageZoomLevel } from "./page-zoom-store";
import type { StripHandle } from "./strip-handle";
import { stripScrollWatch } from "./strip-scroll-watch";

type Point = { x: number; y: number };

/** The zoom the strip lays out at: it opens and closes at fit, whatever Single left in the store. */
export function useStripZoomLevel(zoom: PageZoomStore): number {
	const stored = usePageZoomLevel(zoom);
	const [isOpen, setOpen] = useState(false);
	useLayoutEffect(() => {
		zoom.reset();
		setOpen(true);
		return () => zoom.reset();
	}, [zoom]);
	return isOpen ? stored : ZOOM_MIN;
}

/**
 * The page view's zoom on the scroll strip, kept in the strip's own scroll: the pan is
 * scrollLeft and scrollTop, so one finger pans and scrolls natively. Pinch and
 * Ctrl + wheel zoom at the fingers or the pointer; every scroll they make is the
 * strip's own, so none of it is reading (part 3 §17 C10f).
 */
export function useStripZoom(
	host: RefObject<HTMLDivElement | null>,
	handle: StripHandle | null,
	zoom: PageZoomStore,
	frame: ZoomFrame | null,
	/** The zoom the strip is laid out at. */
	level: number,
) {
	const frameRef = useRef(frame);
	frameRef.current = frame;
	zoom.setFrame(frame);
	const laid = useRef(level);
	const syncing = useRef(false);

	const local = (at: Point): Point => {
		const rect = host.current?.getBoundingClientRect();
		return rect ? { x: at.x - rect.left, y: at.y - rect.top } : at;
	};
	/** The store follows the strip's scroll, so a zoom starts from where the user scrolled. */
	const sync = () => {
		const el = host.current;
		const at = frameRef.current;
		if (!el || !at || zoom.get().zoom !== laid.current) return;
		syncing.current = true;
		zoom.set(withPan(laid.current, at, { x: el.scrollLeft, y: el.scrollTop }));
		syncing.current = false;
	};
	const scrollToPan = () => {
		const el = host.current;
		const at = frameRef.current;
		if (!el || !at || !handle) return;
		const pan = panOf(zoom.get(), at);
		el.scrollLeft = pan.x;
		if (Math.abs(pan.y - el.scrollTop) >= 0.5) handle.scrollTo(pan.y);
	};

	// A pan alone, as two fingers move without spreading, changes no layout.
	// biome-ignore lint/correctness/useExhaustiveDependencies: scrollToPan reads refs and the handle
	useEffect(
		() =>
			zoom.subscribe(() => {
				if (!syncing.current && zoom.get().zoom === laid.current) scrollToPan();
			}),
		[zoom, handle],
	);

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
		const onStart = (event: TouchEvent) => {
			scroll.start(event);
			const next = twoFingers(event);
			// A finger added once one finger has scrolled: the browser owns the moves, and a zoom under its scroll would fight it.
			if (!next || scroll.scrolledAlone()) return;
			if (!pinch) sync();
			pinch = next;
		};
		const onEnd = (event: TouchEvent) => {
			if (pinch) pinch = twoFingers(event);
		};
		const onWheel = (event: WheelEvent) => {
			const at = frameRef.current;
			if (!event.ctrlKey || !at) return;
			event.preventDefault();
			sync();
			zoom.set(
				wheelZoom(zoom.get(), at, event.deltaY, local({ x: event.clientX, y: event.clientY })),
			);
		};
		el.addEventListener("touchstart", onStart, { passive: true });
		// Not passive from the start: Chrome fixes at the touch's start whether its moves can be cancelled.
		el.addEventListener("touchmove", onMove, { passive: false });
		el.addEventListener("touchend", onEnd);
		el.addEventListener("touchcancel", onEnd);
		el.addEventListener("wheel", onWheel, { passive: false });
		return () => {
			el.removeEventListener("touchstart", onStart);
			el.removeEventListener("touchend", onEnd);
			el.removeEventListener("touchcancel", onEnd);
			el.removeEventListener("touchmove", onMove);
			el.removeEventListener("wheel", onWheel);
		};
	}, [host, zoom]);

	return {
		/**
		 * At a new layout, true when it is a new zoom, its pan now on screen; back at fit, `onFit`
		 * re-aims the reading place. False when the zoom is the one laid out before.
		 */
		onLayout(onFit: () => void): boolean {
			const was = laid.current;
			if (was === level) return false;
			laid.current = level;
			if (!handle) return true;
			scrollToPan();
			if (level < was && level <= ZOOM_MIN) onFit();
			return true;
		},
		laidLevel: () => laid.current,
		onScroll: sync,
		onDoubleTap: (at: Point) => {
			const now = frameRef.current;
			if (!now) return;
			sync();
			zoom.set(doubleTapZoom(zoom.get(), now, local(at)));
		},
	};
}
