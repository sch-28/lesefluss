import { NO_FOLLOW_SWIPE_COMMIT_PX, swipeAxis, swipeTurn } from "@/pages/reader/swipe";

type Drag = { id: number; x: number; y: number; axis: "horizontal" | null };

/**
 * The classic page view's swipe without finger-follow: one finger, locked to
 * the horizontal axis at the tap slop, turns a page on release past a short
 * flick. A vertical drag is dropped, a second finger before the lock discards
 * the gesture (a pinch), and a finger whose long press selected a word extends
 * that selection instead.
 */
export function watchSwipeTurns(
	target: HTMLElement,
	on: {
		hasLongPressed(): boolean;
		/** The drag locked horizontal: a selection it would otherwise extend goes. */
		locked(): void;
		turn(direction: 1 | -1): void;
	},
) {
	let drag: Drag | null = null;

	const find = (list: TouchList, id: number) => Array.from(list).find((t) => t.identifier === id);

	const onStart = (event: TouchEvent) => {
		if (event.touches.length > 1) {
			if (drag?.axis !== "horizontal") drag = null;
			return;
		}
		const touch = event.changedTouches[0];
		drag = touch ? { id: touch.identifier, x: touch.clientX, y: touch.clientY, axis: null } : null;
	};
	const onMove = (event: TouchEvent) => {
		if (!drag || drag.axis !== null) return;
		if (on.hasLongPressed()) return;
		const touch = find(event.touches, drag.id);
		if (!touch) return;
		const axis = swipeAxis(touch.clientX - drag.x, touch.clientY - drag.y);
		if (axis === null) return;
		if (axis === "vertical") {
			drag = null;
			return;
		}
		drag.axis = axis;
		on.locked();
	};
	const onEnd = (event: TouchEvent) => {
		const touch = drag && find(event.changedTouches, drag.id);
		if (!drag || !touch) return;
		const ended = drag;
		drag = null;
		if (ended.axis !== "horizontal") return;
		const direction = swipeTurn(touch.clientX - ended.x, NO_FOLLOW_SWIPE_COMMIT_PX);
		if (direction !== 0) on.turn(direction);
	};
	const onCancel = () => {
		drag = null;
	};

	const passive = { passive: true };
	target.addEventListener("touchstart", onStart, passive);
	target.addEventListener("touchmove", onMove, passive);
	target.addEventListener("touchend", onEnd, passive);
	target.addEventListener("touchcancel", onCancel, passive);
	return () => {
		target.removeEventListener("touchstart", onStart);
		target.removeEventListener("touchmove", onMove);
		target.removeEventListener("touchend", onEnd);
		target.removeEventListener("touchcancel", onCancel);
	};
}
