import { type PointerEvent as ReactPointerEvent, useLayoutEffect, useMemo } from "react";
import { isOnButton } from "../page-zones";
import type { StripHold } from "../strip-hold";
import { type DrawArbiter, drawPressOf } from "./draw-arbiter";

/** While drawing, the strip holds the reading place: Done scrolls back to it. */
export function useStripDrawPointers(draw: DrawArbiter | null, strip: StripHold | null) {
	useLayoutEffect(() => {
		if (!draw || !strip) return;
		strip.hold();
		return () => strip.release();
	}, [draw, strip]);
	return useMemo(() => (draw ? stripDrawPointers(draw) : null), [draw]);
}

/**
 * The strip's pointers while drawing: strokes draw, and the pointers the arbiter gives the view
 * (two fingers, a finger once a pen is seen, the middle button, Space and drag) scroll the
 * strip up and down, so a page taller than the screen is drawn on whole (LESE-413.8).
 */
export function stripDrawPointers(draw: DrawArbiter) {
	const panning = new Map<number, number>();
	const meanY = () => {
		let sum = 0;
		for (const y of panning.values()) sum += y;
		return sum / Math.max(1, panning.size);
	};
	const capture = (event: ReactPointerEvent<HTMLElement>) => {
		try {
			event.currentTarget.setPointerCapture(event.pointerId);
			return true;
		} catch {
			return false;
		}
	};
	const letGo = (id: number) => {
		panning.delete(id);
	};
	return {
		onPointerDown(event: ReactPointerEvent<HTMLElement>) {
			if (isOnButton(event)) return;
			const decision = draw.down(drawPressOf(event));
			if (decision === "draw") {
				if (!capture(event)) draw.cancel(event.pointerId);
				return;
			}
			if (decision === "ignore") return;
			if (typeof decision === "object") panning.set(decision.pinchWith.id, decision.pinchWith.y);
			panning.set(event.pointerId, event.clientY);
			capture(event);
			// The middle button's drag is the pan here, not Chromium's autoscroll.
			if (event.button === 1) event.preventDefault();
		},
		onPointerMove(event: ReactPointerEvent<HTMLElement>) {
			if (draw.move(drawPressOf(event)) || !panning.has(event.pointerId)) return;
			const before = meanY();
			panning.set(event.pointerId, event.clientY);
			event.currentTarget.scrollTop -= meanY() - before;
		},
		onPointerUp(event: ReactPointerEvent<HTMLElement>) {
			letGo(event.pointerId);
			draw.up(drawPressOf(event));
		},
		onPointerCancel(event: ReactPointerEvent<HTMLElement>) {
			letGo(event.pointerId);
			draw.cancel(event.pointerId);
		},
	};
}
