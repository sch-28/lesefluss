import { createVelocity } from "@/pages/reader/drag-turn";
import { NO_FOLLOW_SWIPE_COMMIT_PX, swipeAxis, swipeTurn } from "@/pages/reader/swipe";
import type { DragTurn } from "../layouts/page-drag";

type Drag = {
	id: number;
	x: number;
	y: number;
	axis: "horizontal" | null;
	held: DragTurn | null;
	velocity: ReturnType<typeof createVelocity>;
};

/**
 * The page swipe: one finger, locked to the horizontal axis at the tap slop. Where the layout
 * can hold the turn (`begin`), the page follows the finger and the release decides; else it
 * turns on release past a short flick. A vertical drag is dropped, a second finger before the
 * lock discards the gesture (a pinch), and a finger whose long press selected a word extends
 * that selection instead.
 */
export function watchSwipeTurns(
	target: HTMLElement,
	on: {
		hasLongPressed(): boolean;
		/** The drag locked horizontal: a selection it would otherwise extend goes. */
		locked(): void;
		turn(direction: 1 | -1): void;
		/** A turn toward the side the finger holds; null where the page cannot follow it. */
		begin?(side: 1 | -1): DragTurn | null;
	},
) {
	let drag: Drag | null = null;
	const passive = { passive: true };

	const find = (list: TouchList, id: number) => Array.from(list).find((t) => t.identifier === id);

	// Starting a held turn can re-place the chapter under the finger (a quiet turn across its
	// edge and back); the touch's events then go to the removed node and never bubble here.
	let orphan: Node | null = null;
	const followOrphan = (node: EventTarget | null) => {
		if (!(node instanceof Node) || target.contains(node)) return;
		orphan = node;
		node.addEventListener("touchmove", onMove as EventListener, passive);
		node.addEventListener("touchend", onEnd as EventListener, passive);
		node.addEventListener("touchcancel", onCancel, passive);
	};
	const dropOrphan = () => {
		orphan?.removeEventListener("touchmove", onMove as EventListener);
		orphan?.removeEventListener("touchend", onEnd as EventListener);
		orphan?.removeEventListener("touchcancel", onCancel);
		orphan = null;
	};

	const onStart = (event: TouchEvent) => {
		dropOrphan();
		// A touch whose end never came (the WebView paused mid-drag) lets go of its page.
		if (event.touches.length === 1) drag?.held?.cancel();
		if (event.touches.length > 1) {
			if (drag?.axis !== "horizontal") drag = null;
			return;
		}
		const touch = event.changedTouches[0];
		drag = touch
			? {
					id: touch.identifier,
					x: touch.clientX,
					y: touch.clientY,
					axis: null,
					held: null,
					velocity: createVelocity(),
				}
			: null;
	};
	const onMove = (event: TouchEvent) => {
		if (drag?.held) {
			const touch = find(event.touches, drag.id);
			if (!touch) return;
			drag.velocity.add(touch.clientX, event.timeStamp);
			drag.held.move(touch.clientX - drag.x);
			return;
		}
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
		const dx = touch.clientX - drag.x;
		drag.held = on.begin?.(dx < 0 ? 1 : -1) ?? null;
		if (drag.held) followOrphan(event.target);
		drag.velocity.add(touch.clientX, event.timeStamp);
		drag.held?.move(dx);
	};
	const onEnd = (event: TouchEvent) => {
		const touch = drag && find(event.changedTouches, drag.id);
		if (!drag || !touch) return;
		const ended = drag;
		drag = null;
		dropOrphan();
		if (ended.axis !== "horizontal") return;
		if (ended.held)
			return ended.held.release(touch.clientX - ended.x, ended.velocity.get(event.timeStamp));
		const direction = swipeTurn(touch.clientX - ended.x, NO_FOLLOW_SWIPE_COMMIT_PX);
		if (direction !== 0) on.turn(direction);
	};
	const onCancel = () => {
		drag?.held?.cancel();
		drag = null;
		dropOrphan();
	};

	target.addEventListener("touchstart", onStart, passive);
	target.addEventListener("touchmove", onMove, passive);
	target.addEventListener("touchend", onEnd, passive);
	target.addEventListener("touchcancel", onCancel, passive);
	return () => {
		dropOrphan();
		target.removeEventListener("touchstart", onStart);
		target.removeEventListener("touchmove", onMove);
		target.removeEventListener("touchend", onEnd);
		target.removeEventListener("touchcancel", onCancel);
	};
}
