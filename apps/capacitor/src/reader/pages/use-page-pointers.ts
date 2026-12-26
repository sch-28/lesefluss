import { type PointerEvent, type RefObject, useEffect, useRef } from "react";
import { useTapZones } from "@/utils/tap-zones";
import { clickPairs, DOUBLE_TAP_MS, isNear } from "./click-pairs";
import { type DrawArbiter, drawPressOf } from "./marks/draw-arbiter";
import {
	dragTurnSide,
	edgesOf,
	gestureToAction,
	type PageAction,
	type PressContext,
} from "./page-gestures";
import { gestureOf, isOnButton, TAP_SLOP_PX } from "./page-zones";
import { type Direction, panBy } from "./page-zoom";
import { doubleTapZoom, type Pinch, pinchOf, pinchStep } from "./page-zoom-gestures";
import type { PageZoomStore } from "./page-zoom-store";
import type { ZoomHold } from "./use-laid-zoom";
import type { PageDragInput } from "./use-page-drag";
import { usePageFling } from "./use-page-fling";
import { usePageWheel } from "./use-page-wheel";
import type { WordPress } from "./use-word-press";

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
	/** Past the tap slop: the press either holds a turn or never will. */
	isDecided?: boolean;
	isDragging?: boolean;
};

const pointOf = (event: { clientX: number; clientY: number }) => ({
	x: event.clientX,
	y: event.clientY,
});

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
	drag,
	words,
	draw,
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
	/** A turn the page follows under the finger, begun by a sideways drag from the edge the page sits at. */
	drag?: PageDragInput;
	/** The page's words: a press they take (a selection) neither turns, pans nor taps. */
	words?: WordPress;
	/** Drawing on the pages: a stroke takes its pointer, the rest only pan and zoom; nothing turns or taps. */
	draw?: DrawArbiter | null;
}) {
	const tapZones = useTapZones();
	const pointers = useRef(new Map<number, Point>());
	const press = useRef<Press | null>(null);
	const pinch = useRef<Pinch | null>(null);
	const fling = usePageFling(zoom, hold, isEink);
	const pending = useRef<{
		at: Point;
		action: PageAction;
		timer: ReturnType<typeof setTimeout>;
	} | null>(null);
	const clicks = useRef(clickPairs());
	const act = useRef(onAction);
	act.current = draw ? () => {} : onAction; // a waiting tap turns nothing once drawing began

	const local = (at: Point) => {
		const rect = stage.current?.getBoundingClientRect();
		return rect ? { x: at.x - rect.left, y: at.y - rect.top } : at;
	};
	const twoFingers = () => {
		const [a, b] = [...pointers.current.values()];
		return pinchOf(a, b);
	};
	/** A mouse acts at once; a second click in the middle puts the bars back and zooms. */
	const click = (action: PageAction, at: Point, time: number, link?: (at: Point) => boolean) => {
		const isSecond = clicks.current.isSecond(at, time);
		if (action.kind === "none" || link?.(at)) {
			words?.forgetClick();
			return clicks.current.forget();
		}
		if (action.kind !== "bars") words?.forgetClick();
		act.current(action);
		const frame = zoom.frame();
		if (action.kind !== "bars" || isEink || !frame) clicks.current.forget();
		else if (isSecond) zoom.set(doubleTapZoom(zoom.get(), frame, local(at)));
	};
	const tap = (action: PageAction, at: Point, link?: (at: Point) => boolean) => {
		const first = pending.current;
		if (first) clearTimeout(first.timer);
		pending.current = null;
		// A tap with no action only stopped a glide; it follows no link either.
		if (action.kind !== "none" && link?.(at)) return;
		if (first) {
			const frame = zoom.frame();
			if (frame && isNear(first.at, at))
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

	// Unmount only: a re-render (a neighbour drawn, a glide frame) must not drop a waiting tap.
	useEffect(
		() => () => {
			if (pending.current) clearTimeout(pending.current.timer);
		},
		[],
	);
	usePageWheel(host, zoom, hold, local);

	const lift = (id: number) => {
		pointers.current.delete(id);
		if (pinch.current && pointers.current.size < 2) {
			const { mid } = pinch.current;
			pinch.current = null;
			hold?.lift(local(mid));
		}
	};
	// A stroke freezes the fingers already down: a resting hand often lands just before the pen.
	const dropView = () => {
		pointers.current.clear();
		pinch.current = null;
		press.current = null;
		hold?.lift();
	};
	const settleUnlessGliding = () => {
		if (pointers.current.size === 0 && !fling.isGliding()) hold?.lift();
	};
	return {
		onPointerDown(event: PointerEvent) {
			if (isOnButton(event)) return;
			const decision = draw?.down(drawPressOf(event));
			if (decision === "ignore") return;
			if (!draw && event.button !== 0) return;
			const stoppedFling = fling.stop();
			try {
				event.currentTarget.setPointerCapture(event.pointerId);
			} catch {
				// a pointer already gone: its up never comes, so it is not tracked
				draw?.cancel(event.pointerId);
				return;
			}
			if (decision === "draw") return void (pointers.current.size > 0 && dropView());
			if (typeof decision === "object") {
				const { id, ...at } = decision.pinchWith;
				pointers.current.set(id, at);
			}
			pointers.current.set(event.pointerId, pointOf(event));
			hold?.hold();
			if (pointers.current.size === 2) {
				if (press.current?.isDragging) drag?.cancel();
				words?.cancel();
				press.current = null;
				pinch.current = twoFingers();
				return;
			}
			if (pointers.current.size > 1) return;
			const state = zoom.get();
			const frame = zoom.frame();
			const at = pointOf(event);
			const edges = edgesOf(state, frame, direction);
			press.current = {
				id: event.pointerId,
				start: at,
				last: at,
				at: event.timeStamp,
				velocity: { x: 0, y: 0 },
				context: { zoom: state, frame, direction, tapZones, stoppedFling, edges },
			};
			words?.down(at, event.pointerType);
		},
		onPointerMove(event: PointerEvent) {
			if (draw?.move(drawPressOf(event))) return;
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
			held.at = event.timeStamp;
			const from = held.last;
			held.last = at;
			if (words?.move(at)) return;
			if (!held.isDecided) held.isDragging = beginsDrag(held, at);
			if (held.isDragging) return drag?.move(at.x - held.start.x);
			zoom.set(panBy(zoom.get(), frame, { x: from.x - at.x, y: from.y - at.y }));
		},
		onPointerUp(event: PointerEvent) {
			if (draw?.up(drawPressOf(event))) return;
			released(event);
			settleUnlessGliding();
		},
		onPointerCancel(event: PointerEvent) {
			draw?.cancel(event.pointerId);
			if (press.current?.isDragging && press.current.id === event.pointerId) drag?.cancel();
			words?.cancel();
			lift(event.pointerId);
			press.current = null;
			settleUnlessGliding();
		},
	};
	function beginsDrag(held: Press, at: Point): boolean {
		const dx = at.x - held.start.x;
		const dy = at.y - held.start.y;
		if (!drag || words?.isOpen() || Math.hypot(dx, dy) <= TAP_SLOP_PX) return false;
		held.isDecided = true;
		const side = dragTurnSide(dx, dy, held.context);
		return side !== null && drag.begin(side);
	}
	function released(event: PointerEvent) {
		const wasPinching = pinch.current !== null;
		lift(event.pointerId);
		const held = press.current;
		press.current = null;
		if (wasPinching || !held || held.id !== event.pointerId || !host.current) return;
		const end = pointOf(event);
		if (words?.up(end, event.timeStamp)) return;
		if (held.isDragging) {
			const isHeldStill = event.timeStamp - held.at > FLING_HOLD_MS;
			return drag?.end(end.x - held.start.x, isHeldStill ? 0 : held.velocity.x);
		}
		const moved = Math.hypot(end.x - held.start.x, end.y - held.start.y) > TAP_SLOP_PX;
		const flings = moved && event.timeStamp - held.at < FLING_HOLD_MS;
		if (draw) return void (flings && fling.start(held.velocity));
		const gesture = gestureOf(host.current.getBoundingClientRect(), held.start, end);
		const action = gestureToAction(gesture, held.context);
		if (gesture?.kind === "tap")
			return event.pointerType === "mouse"
				? click(action, end, event.timeStamp, onTapAt)
				: tap(action, end, onTapAt);
		if (action.kind === "turn") return act.current(action);
		if (flings) fling.start(held.velocity);
	}
}
