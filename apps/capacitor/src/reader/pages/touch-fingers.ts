import { type Pinch, pinchOf } from "./page-zoom-gestures";

/** Two touches by `Touch.identifier`, which stays the same for a finger while it is down. */
export type Fingers = readonly [number, number];

const pointOf = (touch: Touch) => ({ x: touch.clientX, y: touch.clientY });
const touchOf = (event: TouchEvent, id: number) =>
	Array.from(event.touches).find((touch) => touch.identifier === id);

export function pinchBy(event: TouchEvent, [a, b]: Fingers): Pinch | null {
	const first = touchOf(event, a);
	const second = touchOf(event, b);
	return first && second ? pinchOf(pointOf(first), pointOf(second)) : null;
}

export const firstTwo = (event: TouchEvent): Fingers | null =>
	event.touches.length >= 2 ? [event.touches[0].identifier, event.touches[1].identifier] : null;
