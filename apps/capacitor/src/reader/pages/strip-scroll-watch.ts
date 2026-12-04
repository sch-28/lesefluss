/** Whether one finger has scrolled the strip in the touch now down: a finger added then is the browser's, no pinch. */
export function stripScrollWatch(el: HTMLElement) {
	let scrolled = false;
	let from = { top: 0, left: 0 };
	return {
		start(event: TouchEvent) {
			// Every finger new: a fresh touch, even when the last one's end went to a page the strip dropped.
			if (event.touches.length !== event.changedTouches.length) return;
			scrolled = false;
			from = { top: el.scrollTop, left: el.scrollLeft };
		},
		move(event: TouchEvent) {
			// A real scroll, not a finger's move: a first finger sliding a few pixels before the second lands refuses no pinch.
			const moved =
				Math.abs(el.scrollTop - from.top) >= 1 || Math.abs(el.scrollLeft - from.left) >= 1;
			if (event.touches.length === 1 && moved) scrolled = true;
		},
		end(event: TouchEvent) {
			// Down to one finger after a pinch that panned: that pan is no one-finger scroll, so a re-grip pinches again.
			if (event.touches.length === 1) from = { top: el.scrollTop, left: el.scrollLeft };
		},
		/** The strip scrolled itself, as a pinch's layout does after its fingers lift: no finger's scroll. */
		rebase() {
			from = { top: el.scrollTop, left: el.scrollLeft };
		},
		scrolledAlone: () => scrolled,
	};
}
