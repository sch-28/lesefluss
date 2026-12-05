import { type PointerEvent, useRef } from "react";
import { isOnButton, TAP_SLOP_PX } from "./page-zones";
import type { Point } from "./page-zoom";

type Handler = (event: PointerEvent<HTMLElement>) => void;

/**
 * `handlers` with a left-button mouse drag added that scrolls the element as a finger does
 * (LESE-358); off on e-ink, which steps a screen instead of scrolling.
 */
export function useMouseDragScroll(
	isEink: boolean,
	handlers: { onPointerDown: Handler; onPointerCancel: Handler; onPointerUp: Handler },
) {
	const drag = useRef<{ id: number; from: Point; scroll: Point } | null>(null);
	const end: Handler = (event) => {
		drag.current = null;
		event.currentTarget.style.cursor = "";
	};
	return {
		onPointerDown: (event: PointerEvent<HTMLElement>) => {
			handlers.onPointerDown(event);
			if (isEink || event.pointerType !== "mouse" || event.button !== 0 || isOnButton(event))
				return;
			const el = event.currentTarget;
			try {
				el.setPointerCapture(event.pointerId);
			} catch {
				return;
			}
			drag.current = {
				id: event.pointerId,
				from: { x: event.clientX, y: event.clientY },
				scroll: { x: el.scrollLeft, y: el.scrollTop },
			};
		},
		onPointerMove: (event: PointerEvent<HTMLElement>) => {
			const held = drag.current;
			if (!held || held.id !== event.pointerId) return;
			const el = event.currentTarget;
			const dx = event.clientX - held.from.x;
			const dy = event.clientY - held.from.y;
			if (!el.style.cursor && Math.hypot(dx, dy) > TAP_SLOP_PX) el.style.cursor = "grabbing";
			el.scrollLeft = held.scroll.x - dx;
			el.scrollTop = held.scroll.y - dy;
		},
		onPointerCancel: (event: PointerEvent<HTMLElement>) => {
			end(event);
			handlers.onPointerCancel(event);
		},
		onPointerUp: (event: PointerEvent<HTMLElement>) => {
			end(event);
			handlers.onPointerUp(event);
		},
	};
}
