import { useLayoutEffect, useState } from "react";
import { offsetOf, type PageZoom, SHARPEN_MS, ZOOM_MIN, type ZoomFrame } from "./page-zoom";
import type { PageZoomStore } from "./page-zoom-store";

type Laid = {
	level: number;
	/** Laid out at the end of a pinch, a double tap or a Ctrl + wheel, which kept the point under the fingers or the pointer. */
	isAtPoint: boolean;
};

/**
 * The zoom the strip lays out at: it opens and closes at fit, whatever Single left in the store.
 * A pinch lays out once its fingers lift and Ctrl + wheel once it rests; until then the strip
 * only scales, as relaying out every page each frame stutters (LESE-344).
 */
export function useStripLaidZoom(zoom: PageZoomStore) {
	const [laid, setLaid] = useState<Laid>({ level: ZOOM_MIN, isAtPoint: false });
	const [laying] = useState(() => {
		let isHeld = false;
		let wheelRest: ReturnType<typeof setTimeout> | undefined;
		const layNow = (isAtPoint: boolean) => {
			const level = zoom.get().zoom;
			setLaid((was) => (was.level === level ? was : { level, isAtPoint }));
		};
		return {
			changed() {
				if (!isHeld) layNow(false);
			},
			hold() {
				isHeld = true;
				clearTimeout(wheelRest);
			},
			lift() {
				isHeld = false;
				clearTimeout(wheelRest);
				layNow(true);
			},
			holdForWheel() {
				isHeld = true;
				clearTimeout(wheelRest);
				wheelRest = setTimeout(() => {
					isHeld = false;
					layNow(true);
				}, SHARPEN_MS);
			},
			stop: () => clearTimeout(wheelRest),
		};
	});
	useLayoutEffect(() => {
		zoom.reset();
		laying.changed();
		const unsubscribe = zoom.subscribe(laying.changed);
		return () => {
			unsubscribe();
			laying.stop();
			zoom.reset();
		};
	}, [zoom, laying]);
	return { ...laid, hold: laying.hold, lift: laying.lift, holdForWheel: laying.holdForWheel };
}

export type StripLaidZoom = ReturnType<typeof useStripLaidZoom>;

/** The laid-out pages moved and scaled to where the store's zoom puts them, with no layout. */
export function scaleToZoom(
	strip: HTMLElement,
	pages: HTMLElement,
	state: PageZoom,
	frame: ZoomFrame | null,
	laidLevel: number,
) {
	if (!frame || state.zoom === laidLevel) {
		pages.style.transform = "";
		return;
	}
	const to = offsetOf(state, frame);
	const x = to.x - (pages.offsetLeft - strip.scrollLeft);
	const y = to.y + strip.scrollTop;
	pages.style.transformOrigin = "0 0";
	pages.style.transform = `translate(${x}px, ${y}px) scale(${state.zoom / laidLevel})`;
}
