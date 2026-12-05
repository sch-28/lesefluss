import { useEffect, useRef } from "react";
import { clickPairs, DOUBLE_TAP_MS, isNear } from "./click-pairs";
import type { Point } from "./page-zoom";

/**
 * With `onDoubleTap` a tap waits for a second one nearby, which goes there instead; without, it
 * acts at once. A mouse click never waits: it acts, and a second one nearby goes to `onDoubleTap`.
 */
export function useDoubleTap(onTap: () => void, onDoubleTap?: (at: Point) => void) {
	const waiting = useRef<{ at: Point; timer: ReturnType<typeof setTimeout> } | null>(null);
	const clicks = useRef(clickPairs());
	const tap = useRef(onTap);
	tap.current = onTap;
	useEffect(
		() => () => {
			if (waiting.current) clearTimeout(waiting.current.timer);
		},
		[],
	);
	return (at: Point, press?: { pointerType: string; timeStamp: number }) => {
		const first = waiting.current;
		waiting.current = null;
		if (first) {
			clearTimeout(first.timer);
			if (isNear(first.at, at)) return onDoubleTap?.(at);
			tap.current();
		}
		if (!onDoubleTap || press?.pointerType === "mouse") {
			tap.current();
			if (press && clicks.current.isSecond(at, press.timeStamp)) onDoubleTap?.(at);
			return;
		}
		const timer = setTimeout(() => {
			waiting.current = null;
			tap.current();
		}, DOUBLE_TAP_MS);
		waiting.current = { at, timer };
	};
}
