import type { PointerEvent } from "react";

const barPresses = new WeakSet<Event>();

/**
 * The selection bar's presses, its portalled drawer's too, bubble through React to the page; marked
 * rather than stopped, so the drawer still sees a tap outside it and closes.
 */
export const markBarPress = (event: PointerEvent) => barPresses.add(event.nativeEvent);

type Handler<E> = (event: E) => void;
type Pointers<E> = {
	onPointerDown: Handler<E>;
	onPointerMove: Handler<E>;
	onPointerUp: Handler<E>;
	onPointerCancel: Handler<E>;
};

/** A page's pointer handlers that leave the selection bar's presses alone. */
export function pagePressesOnly<E extends PointerEvent, P extends Pointers<E>>(handlers: P): P {
	const own =
		(handler: Handler<E>): Handler<E> =>
		(event) => {
			if (!barPresses.has(event.nativeEvent)) handler(event);
		};
	return {
		...handlers,
		onPointerDown: own(handlers.onPointerDown),
		onPointerMove: own(handlers.onPointerMove),
		onPointerUp: own(handlers.onPointerUp),
		onPointerCancel: own(handlers.onPointerCancel),
	};
}
