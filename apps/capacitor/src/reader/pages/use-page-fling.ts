import { isMotionReduced } from "@lesefluss/ui/use-prefers-reduced-motion";
import { useEffect, useRef } from "react";
import { type Point, panBy } from "./page-zoom";
import type { PageZoomStore } from "./page-zoom-store";
import type { ZoomHold } from "./use-laid-zoom";

/** px per ms: slower releases just stop. */
const FLING_MIN = 0.3;
const FLING_STOP = 0.02;
/** Velocity kept per 16 ms frame. */
const FLING_DECAY = 0.95;

/** A zoomed page released while moving glides on, slowing, until it stops or reaches an edge. */
export function usePageFling(zoom: PageZoomStore, hold: ZoomHold | undefined, isEink: boolean) {
	const fling = useRef<number | null>(null);
	useEffect(
		() => () => {
			if (fling.current !== null) cancelAnimationFrame(fling.current);
		},
		[],
	);
	return {
		isGliding: () => fling.current !== null,
		/** True when a glide was stopped. */
		stop() {
			if (fling.current === null) return false;
			cancelAnimationFrame(fling.current);
			fling.current = null;
			return true;
		},
		start(from: Point) {
			if (isEink || isMotionReduced() || Math.hypot(from.x, from.y) < FLING_MIN) return;
			let velocity = from;
			let then = performance.now();
			const glide = (now: number) => {
				const frame = zoom.frame();
				const before = zoom.get();
				const dt = now - then;
				then = now;
				if (frame) zoom.set(panBy(before, frame, { x: -velocity.x * dt, y: -velocity.y * dt }));
				const decay = FLING_DECAY ** (dt / 16);
				velocity = { x: velocity.x * decay, y: velocity.y * decay };
				const isDone = zoom.get() === before || Math.hypot(velocity.x, velocity.y) < FLING_STOP;
				fling.current = isDone ? null : requestAnimationFrame(glide);
				if (isDone) hold?.lift();
			};
			fling.current = requestAnimationFrame(glide);
		},
	};
}
