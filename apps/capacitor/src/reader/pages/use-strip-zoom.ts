import { type RefObject, useEffect, useRef } from "react";
import { doubleTapZoom, type Point, panOf, withPan, ZOOM_MIN, type ZoomFrame } from "./page-zoom";
import type { PageZoomStore } from "./page-zoom-store";
import type { StripHandle } from "./strip-handle";
import { type StripLaidZoom, scaleToZoom } from "./use-strip-laid-zoom";
import { useStripPinch } from "./use-strip-pinch";

/**
 * The page view's zoom on the scroll strip, kept in the strip's own scroll: the pan is
 * scrollLeft and scrollTop, so one finger pans and scrolls natively. Pinch and
 * Ctrl + wheel zoom at the fingers or the pointer; every scroll they make is the
 * strip's own, so none of it is reading (part 3 §17 C10f). Between layouts `pages`
 * shows the store's zoom as a transform.
 */
export function useStripZoom(
	host: RefObject<HTMLDivElement | null>,
	handle: StripHandle | null,
	zoom: PageZoomStore,
	frame: ZoomFrame | null,
	laidZoom: StripLaidZoom,
) {
	const { level } = laidZoom;
	const frameRef = useRef(frame);
	frameRef.current = frame;
	zoom.setFrame(frame);
	const laidZoomRef = useRef(laidZoom);
	laidZoomRef.current = laidZoom;
	const laidLevel = useRef(level);
	const pages = useRef<HTMLDivElement>(null);
	const syncing = useRef(false);

	const local = (at: Point): Point => {
		const rect = host.current?.getBoundingClientRect();
		return rect ? { x: at.x - rect.left, y: at.y - rect.top } : at;
	};
	/** The store follows the strip's scroll, so a zoom starts from where the user scrolled. */
	const sync = () => {
		const el = host.current;
		const at = frameRef.current;
		if (!el || !at || zoom.get().zoom !== laidLevel.current) return;
		syncing.current = true;
		zoom.set(withPan(laidLevel.current, at, { x: el.scrollLeft, y: el.scrollTop }));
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
	const scaleToStore = () => {
		const el = host.current;
		if (el && pages.current)
			scaleToZoom(el, pages.current, zoom.get(), frameRef.current, laidLevel.current);
	};

	// A pan alone, as two fingers move without spreading, changes no layout.
	// biome-ignore lint/correctness/useExhaustiveDependencies: scrollToPan and scaleToStore read refs and the handle
	useEffect(
		() =>
			zoom.subscribe(() => {
				if (syncing.current) return;
				if (zoom.get().zoom === laidLevel.current) scrollToPan();
				scaleToStore();
			}),
		[zoom, handle],
	);

	const scrollWatch = useStripPinch(host, zoom, frameRef, laidZoomRef, local, sync);

	return {
		/**
		 * At a new layout, true when it is a new zoom, its pan now on screen; back at fit from the
		 * bar or the keys, `onFit` re-aims the reading place. A pinch, a double tap or Ctrl + wheel
		 * back to fit keeps the point under the finger instead (LESE-344, LESE-345). False when the
		 * zoom is the one laid out before.
		 */
		onLayout(onFit: () => void): boolean {
			const was = laidLevel.current;
			if (was === level) return false;
			laidLevel.current = level;
			if (!handle) return true;
			scrollToPan();
			scaleToStore();
			scrollWatch.current?.rebase();
			if (level < was && level <= ZOOM_MIN && !laidZoom.isAtPoint) onFit();
			return true;
		},
		pages,
		laidLevel: () => laidLevel.current,
		onScroll() {
			if (zoom.get().zoom === laidLevel.current) sync();
			else scaleToStore();
		},
		onDoubleTap: (at: Point) => {
			const now = frameRef.current;
			if (!now) return;
			sync();
			// Laid out at once, as at a pinch's end: back at fit the tapped point stays under the finger.
			laidZoomRef.current.hold();
			zoom.set(doubleTapZoom(zoom.get(), now, local(at)));
			laidZoomRef.current.lift();
		},
	};
}
