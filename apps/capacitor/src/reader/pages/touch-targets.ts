type TouchListener = (event: TouchEvent) => void;

/**
 * A touch's moves and end go to the node it started on, even once that node left the page, and
 * then never bubble to the strip: a page's canvas swapped for a sharper one under a pinch stalled
 * it (LESE-345). So each finger's own node is listened to as well, and each event handled once.
 */
export function touchTargets(strip: HTMLElement, onMove: TouchListener, onEnd: TouchListener) {
	const followed = new Set<EventTarget>();
	let lastHandled: Event | null = null;
	const once = (handle: TouchListener) => (event: TouchEvent) => {
		if (event === lastHandled) return;
		lastHandled = event;
		handle(event);
	};
	const move = once(onMove);
	const end = once((event) => {
		if (event.touches.length === 0) unfollow();
		onEnd(event);
	});
	const unfollow = () => {
		for (const target of followed) {
			target.removeEventListener("touchmove", move as EventListener);
			target.removeEventListener("touchend", end as EventListener);
			target.removeEventListener("touchcancel", end as EventListener);
		}
		followed.clear();
	};
	return {
		/** The strip's own move and end listeners; returns their removal, which lets every node go. */
		listen() {
			// Not passive from the start: Chrome fixes at the touch's start whether its moves can be cancelled.
			strip.addEventListener("touchmove", move, { passive: false });
			strip.addEventListener("touchend", end);
			strip.addEventListener("touchcancel", end);
			return () => {
				unfollow();
				strip.removeEventListener("touchmove", move);
				strip.removeEventListener("touchend", end);
				strip.removeEventListener("touchcancel", end);
			};
		},
		/** At a touchstart: listens to its new fingers' nodes, dropping a finished touch's first. */
		follow(event: TouchEvent) {
			if (event.touches.length === event.changedTouches.length) unfollow();
			for (const touch of Array.from(event.changedTouches)) {
				const target = touch.target;
				if (!target || target === strip || followed.has(target)) continue;
				followed.add(target);
				target.addEventListener("touchmove", move as EventListener, { passive: false });
				target.addEventListener("touchend", end as EventListener);
				target.addEventListener("touchcancel", end as EventListener);
			}
		},
	};
}
