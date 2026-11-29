/** A trackpad sends a stream of small deltas per swipe: one turn per gesture, not per event. */
const WHEEL_TURN_PX = 40;
const WHEEL_REST_MS = 250;

export function wheelTurns(turn: (direction: 1 | -1) => void) {
	let sum = 0;
	let at = Number.NEGATIVE_INFINITY;
	let turned = false;
	return (event: WheelEvent) => {
		event.preventDefault();
		const delta = Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
		if (event.timeStamp - at > WHEEL_REST_MS) {
			sum = 0;
			turned = false;
		}
		at = event.timeStamp;
		sum += delta;
		if (turned || Math.abs(sum) < WHEEL_TURN_PX) return;
		turned = true;
		turn(sum > 0 ? 1 : -1);
	};
}
