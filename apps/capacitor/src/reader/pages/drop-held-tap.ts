/**
 * Lifting the finger that opened a menu must act on nothing: Chrome snaps that tap to the nearest
 * entry, and its mousedown takes the menu's focus. Called while the finger is still down.
 */
export function dropHeldTap() {
	const listening = new AbortController();
	const options = { capture: true, passive: false, signal: listening.signal };
	window.addEventListener(
		"touchend",
		(event) => {
			event.preventDefault();
			if (event.touches.length === 0) listening.abort();
		},
		options,
	);
	window.addEventListener("touchcancel", () => listening.abort(), options);
	// The lift was missed: this is the next press's first finger.
	window.addEventListener(
		"touchstart",
		(event) => event.touches.length === 1 && listening.abort(),
		options,
	);
}
