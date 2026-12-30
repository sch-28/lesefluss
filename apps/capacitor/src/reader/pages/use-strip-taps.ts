import { type PointerEvent, useRef } from "react";
import { tapTurn, useTapZones } from "@/utils/tap-zones";
import { isOnButton, pageZone, SWIPE_MIN_PX, TAP_SLOP_PX } from "./page-zones";
import { useMouseDragScroll } from "./use-mouse-drag-scroll";

/**
 * Off e-ink any tap shows or hides the bars, and a finger or a mouse drag scrolls. On e-ink, which
 * cannot scroll smoothly, the outer thirds and a swipe up or down step a screen.
 */
export function useStripTaps(
	isEink: boolean,
	onMiddleTap: (at: { x: number; y: number }, press: PointerEvent) => void,
	onStep: (by: 1 | -1) => void,
	/** A tap the caller acts on itself (a link); true when it did. */
	onTapAt?: (at: { x: number; y: number }) => boolean,
) {
	const start = useRef<{ x: number; y: number } | null>(null);
	const tapZones = useTapZones();
	return useMouseDragScroll(isEink, {
		onPointerDown: (event) => {
			start.current = event.isPrimary ? { x: event.clientX, y: event.clientY } : null;
		},
		onPointerCancel: () => {
			start.current = null;
		},
		onPointerUp: (event) => {
			const from = start.current;
			start.current = null;
			if (!from || !event.isPrimary || isOnButton(event)) return;
			const end = { x: event.clientX, y: event.clientY };
			const dy = end.y - from.y;
			if (isEink && Math.abs(dy) >= SWIPE_MIN_PX && Math.abs(dy) > 2 * Math.abs(end.x - from.x))
				return onStep(dy < 0 ? 1 : -1);
			if (Math.hypot(end.x - from.x, dy) > TAP_SLOP_PX || onTapAt?.(end)) return;
			const zone = isEink ? pageZone(event.currentTarget.getBoundingClientRect(), end.x) : 0;
			return zone === 0 ? onMiddleTap(end, event) : onStep(tapTurn(zone, false, tapZones));
		},
	});
}
