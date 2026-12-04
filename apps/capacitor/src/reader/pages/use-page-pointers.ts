import { isMotionReduced } from "@lesefluss/ui/use-prefers-reduced-motion";
import { type PointerEvent, type RefObject, useEffect, useRef } from "react";
import { edgesOf, gestureToAction, type PageAction, type PressContext } from "./page-gestures";
import { gestureOf, TAP_SLOP_PX } from "./page-zones";
import { type Direction, doubleTapZoom, panBy } from "./page-zoom";
import { type Pinch, pinchOf, pinchStep, wheelZoom } from "./page-zoom-gestures";
import type { PageZoomStore } from "./page-zoom-store";
import type { ZoomHold } from "./use-laid-zoom";

/** A tap waits this long for a second one before it acts; e-ink has no double tap and no wait. */
export const DOUBLE_TAP_MS = 250;
export const DOUBLE_TAP_PX = 30;
/** px per ms: slower releases just stop. */
const FLING_MIN = 0.3;
const FLING_STOP = 0.02;
/** Velocity kept per 16 ms frame. */
const FLING_DECAY = 0.95;
/** A release this long after the last move is a hold, not a fling. */
const FLING_HOLD_MS = 80;

type Point = { x: number; y: number };
type Press = {
	id: number;
	start: Point;
	last: Point;
	at: number;
	velocity: Point;
	context: PressContext;
};

const pointOf = (event: { clientX: number; clientY: number }) => ({
	x: event.clientX,
	y: event.clientY,
});
const isOnControl = (event: PointerEvent) =>
	event.target instanceof Element && event.target.closest("button") !== null;

/**
 * The page's pointers: taps and swipes become page actions, a drag pans a page larger than the view,
 * two fingers (or ctrl + wheel, a trackpad pinch) zoom at their midpoint, a release while moving
 * glides on. All of it moves the zoom store only; turns go through `onAction`.
 */
export function usePagePointers({
	host,
	stage,
	zoom,
	hold,
	direction,
	isEink,
	onAction,
	onTapAt,
}: {
	host: RefObject<HTMLElement | null>;
	/** The box the page is laid out in: zoom focal points are measured from it. */
	stage: RefObject<HTMLElement | null>;
	zoom: PageZoomStore;
	/** Holds the sharp draw while a pinch or Ctrl + wheel still zooms. */
	hold?: ZoomHold;
	direction: Direction;
	isEink: boolean;
	onAction: (action: PageAction) => void;
	/** A tap the caller acts on itself (a link), instead of it and of a waiting one; true when it did. */
	onTapAt?: (at: Point) => boolean;
}) {
	const pointers = useRef(new Map<number, Point>());
	const press = useRef<Press | null>(null);
	const pinch = useRef<Pinch | null>(null);
	const fling = useRef<number | null>(null);
	const pending = useRef<{
		at: Point;
		action: PageAction;
		timer: ReturnType<typeof setTimeout>;
	} | null>(null);
	const act = useRef(onAction);
	act.current = onAction;

	const local = (at: Point) => {
		const rect = stage.current?.getBoundingClientRect();
		return rect ? { x: at.x - rect.left, y: at.y - rect.top } : at;
	};
	const twoFingers = () => {
		const [a, b] = [...pointers.current.values()];
		return pinchOf(a, b);
	};
	const stopFling = () => {
		if (fling.current === null) return false;
		cancelAnimationFrame(fling.current);
		fling.current = null;
		return true;
	};
	const startFling = (from: Point) => {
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
	};
	const tap = (action: PageAction, at: Point, link?: (at: Point) => boolean) => {
		const first = pending.current;
		if (first) clearTimeout(first.timer);
		pending.current = null;
		// A tap with no action only stopped a glide; it follows no link either.
		if (action.kind !== "none" && link?.(at)) return;
		if (first) {
			const frame = zoom.frame();
			if (frame && Math.hypot(first.at.x - at.x, first.at.y - at.y) <= DOUBLE_TAP_PX)
				return void zoom.set(doubleTapZoom(zoom.get(), frame, local(at)));
			act.current(first.action);
		}
		if (action.kind === "none") return;
		if (isEink || !zoom.frame()) return void act.current(action);
		const timer = setTimeout(() => {
			pending.current = null;
			act.current(action);
		}, DOUBLE_TAP_MS);
		pending.current = { at, action, timer };
	};

	// Unmount only: a re-render (a neighbour drawn, a glide frame) must not drop a waiting tap or a fling.
	useEffect(
		() => () => {
			if (fling.current !== null) cancelAnimationFrame(fling.current);
			if (pending.current) clearTimeout(pending.current.timer);
		},
		[],
	);
	useEffect(() => {
		const el = host.current;
		if (!el) return;
		const wheel = (event: WheelEvent) => {
			const frame = zoom.frame();
			if (!frame) return;
			const state = zoom.get();
			const focal = event.ctrlKey ? local(pointOf(event)) : undefined;
			hold?.holdForWheel(focal);
			const next = focal
				? wheelZoom(state, frame, event.deltaY, focal)
				: panBy(state, frame, { x: event.deltaX, y: event.deltaY });
			zoom.set(next);
			if (zoom.get() !== state || event.ctrlKey) event.preventDefault();
		};
		el.addEventListener("wheel", wheel, { passive: false });
		return () => el.removeEventListener("wheel", wheel);
	});

	const lift = (id: number) => {
		pointers.current.delete(id);
		if (pinch.current && pointers.current.size < 2) {
			const { mid } = pinch.current;
			pinch.current = null;
			hold?.lift(local(mid));
		}
	};
	const settleUnlessGliding = () => {
		if (pointers.current.size === 0 && fling.current === null) hold?.lift();
	};
	return {
		onPointerDown(event: PointerEvent) {
			if (event.button !== 0 || isOnControl(event)) return;
			const stoppedFling = stopFling();
			try {
				event.currentTarget.setPointerCapture(event.pointerId);
			} catch {
				// a pointer already gone: its up never comes, so it is not tracked
				return;
			}
			pointers.current.set(event.pointerId, pointOf(event));
			hold?.hold();
			if (pointers.current.size === 2) {
				press.current = null;
				pinch.current = twoFingers();
				return;
			}
			if (pointers.current.size > 1) return;
			const state = zoom.get();
			const frame = zoom.frame();
			const at = pointOf(event);
			press.current = {
				id: event.pointerId,
				start: at,
				last: at,
				at: event.timeStamp,
				velocity: { x: 0, y: 0 },
				context: {
					zoom: state,
					frame,
					direction,
					stoppedFling,
					edges: edgesOf(state, frame, direction),
				},
			};
		},
		onPointerMove(event: PointerEvent) {
			if (!pointers.current.has(event.pointerId)) return;
			const at = pointOf(event);
			pointers.current.set(event.pointerId, at);
			const frame = zoom.frame();
			if (!frame) return;
			if (pinch.current) {
				const next = twoFingers();
				zoom.set(pinchStep(zoom.get(), frame, pinch.current, next, local(next.mid)));
				pinch.current = next;
				return;
			}
			const held = press.current;
			if (!held || held.id !== event.pointerId) return;
			const dt = Math.max(1, event.timeStamp - held.at);
			held.velocity = { x: (at.x - held.last.x) / dt, y: (at.y - held.last.y) / dt };
			zoom.set(panBy(zoom.get(), frame, { x: held.last.x - at.x, y: held.last.y - at.y }));
			held.last = at;
			held.at = event.timeStamp;
		},
		onPointerUp(event: PointerEvent) {
			released(event);
			settleUnlessGliding();
		},
		onPointerCancel(event: PointerEvent) {
			lift(event.pointerId);
			press.current = null;
			settleUnlessGliding();
		},
	};
	function released(event: PointerEvent) {
		const wasPinching = pinch.current !== null;
		lift(event.pointerId);
		const held = press.current;
		press.current = null;
		if (wasPinching || !held || held.id !== event.pointerId || !host.current) return;
		const end = pointOf(event);
		const gesture = gestureOf(host.current.getBoundingClientRect(), held.start, end);
		const action = gestureToAction(gesture, held.context);
		if (gesture?.kind === "tap") return tap(action, end, onTapAt);
		if (action.kind === "turn") return act.current(action);
		const moved = Math.hypot(end.x - held.start.x, end.y - held.start.y) > TAP_SLOP_PX;
		if (moved && event.timeStamp - held.at < FLING_HOLD_MS) startFling(held.velocity);
	}
}
