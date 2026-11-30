import { useEffect, useRef } from "react";
import { DOUBLE_TAP_MS, DOUBLE_TAP_PX } from "./use-page-pointers";

type Point = { x: number; y: number };

/** With `onDoubleTap` a tap waits for a second one nearby, which goes there instead; without, it acts at once. */
export function useDoubleTap(onTap: () => void, onDoubleTap?: (at: Point) => void) {
	const waiting = useRef<{ at: Point; timer: ReturnType<typeof setTimeout> } | null>(null);
	const tap = useRef(onTap);
	tap.current = onTap;
	useEffect(
		() => () => {
			if (waiting.current) clearTimeout(waiting.current.timer);
		},
		[],
	);
	return (at: Point) => {
		const first = waiting.current;
		waiting.current = null;
		if (first) {
			clearTimeout(first.timer);
			if (Math.hypot(first.at.x - at.x, first.at.y - at.y) <= DOUBLE_TAP_PX)
				return onDoubleTap?.(at);
			tap.current();
		}
		if (!onDoubleTap) return tap.current();
		const timer = setTimeout(() => {
			waiting.current = null;
			tap.current();
		}, DOUBLE_TAP_MS);
		waiting.current = { at, timer };
	};
}
