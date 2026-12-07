export type TouchPresses = {
	/** A finger is down on the view. */
	isPressed(): boolean;
	destroy(): void;
};

/**
 * Fingers that touched down on the scroll view, one press each, by identifier:
 * `touches` lists every finger on the screen, and the end of one that started
 * on a bar never reaches the view. A tracked finger missing from a later
 * event's list lifted unseen (§17 I2n). A hidden page or a window blur ends
 * every touch, since their ends go elsewhere.
 */
export function watchTouchPresses(
	viewport: HTMLElement,
	on: { press(): void; release(): void },
): TouchPresses {
	const doc = viewport.ownerDocument;
	const win = doc.defaultView;
	let held: number[] = [];

	const hold = (next: number[]) => {
		const before = held;
		held = next;
		for (const id of before) if (!next.includes(id)) on.release();
		for (const id of next) if (!before.includes(id)) on.press();
	};
	const ids = (list: TouchList) => Array.from(list, (t) => t.identifier);
	const stillDown = (event: TouchEvent) => held.filter((id) => ids(event.touches).includes(id));
	const onTouchStart = (event: TouchEvent) =>
		hold([...new Set([...stillDown(event), ...ids(event.changedTouches)])]);
	const onTouchEnd = (event: TouchEvent) => {
		const ended = ids(event.changedTouches);
		hold(stillDown(event).filter((id) => !ended.includes(id)));
	};
	const releaseAll = () => hold([]);
	const onVisibility = () => {
		if (doc.visibilityState === "hidden") releaseAll();
	};

	const passive = { passive: true };
	viewport.addEventListener("touchstart", onTouchStart, passive);
	viewport.addEventListener("touchend", onTouchEnd, passive);
	viewport.addEventListener("touchcancel", onTouchEnd, passive);
	doc.addEventListener("visibilitychange", onVisibility);
	win?.addEventListener("blur", releaseAll);

	return {
		isPressed: () => held.length > 0,
		destroy() {
			viewport.removeEventListener("touchstart", onTouchStart);
			viewport.removeEventListener("touchend", onTouchEnd);
			viewport.removeEventListener("touchcancel", onTouchEnd);
			doc.removeEventListener("visibilitychange", onVisibility);
			win?.removeEventListener("blur", releaseAll);
		},
	};
}
