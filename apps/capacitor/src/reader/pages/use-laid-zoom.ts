import { useLayoutEffect, useState } from "react";
import { ZOOM_MIN } from "./page-zoom";
import type { PageZoomStore } from "./page-zoom-store";

/**
 * Ctrl + wheel and a trackpad's pinch send no end, so they count as ended once no event came for
 * this long: a trackpad sends one each frame, and this spans three at 60 Hz, two at 30.
 */
export const WHEEL_REST_MS = 60;

type Laid = {
	level: number;
	/** Laid out at the end of a pinch, a double tap or a Ctrl + wheel, which kept the point under the fingers or the pointer. */
	isAtPoint: boolean;
	/** A pinch or Ctrl + wheel is zooming: what it shows now is stale before a sharper draw lands. */
	isHeld: boolean;
};

/**
 * The zoom pages lay out and draw sharp at. A pinch holds it until its fingers lift and
 * Ctrl + wheel until it rests; a zoom with a known end (a double tap, the bar, the keys) lays
 * out at once. While held the pages only scale: relaying out or redrawing each gesture frame
 * stutters (LESE-344), and a sharper draw of a zoom still moving is stale before it lands.
 * `opensAtFit`: opens and closes at fit, whatever another view left in the store.
 */
export function useLaidZoom(zoom: PageZoomStore, { opensAtFit }: { opensAtFit: boolean }) {
	const [laid, setLaid] = useState<Laid>(() => ({
		level: opensAtFit ? ZOOM_MIN : zoom.get().zoom,
		isAtPoint: false,
		isHeld: false,
	}));
	const [laying] = useState(() => {
		let isHeld = false;
		let wheelRest: ReturnType<typeof setTimeout> | undefined;
		const layNow = (isAtPoint: boolean) => {
			const level = zoom.get().zoom;
			setLaid((was) => {
				if (was.level !== level) return { level, isAtPoint, isHeld: false };
				return was.isHeld ? { ...was, isHeld: false } : was;
			});
		};
		const holdNow = () => {
			isHeld = true;
			clearTimeout(wheelRest);
			setLaid((was) => (was.isHeld ? was : { ...was, isHeld: true }));
		};
		return {
			changed() {
				if (!isHeld) layNow(false);
			},
			hold: holdNow,
			lift() {
				isHeld = false;
				clearTimeout(wheelRest);
				layNow(true);
			},
			holdForWheel() {
				holdNow();
				wheelRest = setTimeout(() => {
					isHeld = false;
					layNow(true);
				}, WHEEL_REST_MS);
			},
			stop: () => clearTimeout(wheelRest),
		};
	});
	useLayoutEffect(() => {
		if (opensAtFit) zoom.reset();
		laying.changed();
		const unsubscribe = zoom.subscribe(laying.changed);
		return () => {
			unsubscribe();
			laying.stop();
			if (opensAtFit) zoom.reset();
		};
	}, [zoom, laying, opensAtFit]);
	return { ...laid, hold: laying.hold, lift: laying.lift, holdForWheel: laying.holdForWheel };
}

export type LaidZoom = ReturnType<typeof useLaidZoom>;
export type ZoomHold = Pick<LaidZoom, "hold" | "lift" | "holdForWheel">;
