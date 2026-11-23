/** Chrome fires no scrollend after a selection drag's autoscroll (§17 I4d): a mouse scroll quiet this long has ended. */
export const MOUSE_SCROLL_QUIET_MS = 300;

export type PressHandlers = {
	press(): void;
	release(): void;
	/** A scroll the user started is still moving. */
	isScrolling(): boolean;
	/** Ends that scroll as its scrollend would. */
	endScroll(): void;
};

export type ScrollPresses = {
	/** A finger or a mouse button is down on the view. */
	isPressed(): boolean;
	/** Call on each user scroll and on its scrollend. */
	scrolled(): void;
	scrollEnded(): void;
	destroy(): void;
};

/**
 * Fingers and the mouse button on the scroll view, as press and release. A
 * touch presses by its touch events alone: the browser cancels the pointer at a
 * pan's start (§17 I2j).
 */
export function watchScrollPresses(viewport: HTMLElement, handlers: PressHandlers): ScrollPresses {
	const view = viewport.ownerDocument.defaultView;
	let touches = 0;
	let mouseDown = false;
	let quietTimer: ReturnType<typeof setTimeout> | undefined;

	const stopQuietWait = () => {
		clearTimeout(quietTimer);
		quietTimer = undefined;
	};
	const awaitMouseScrollEnd = () => {
		clearTimeout(quietTimer);
		quietTimer = setTimeout(() => {
			quietTimer = undefined;
			if (handlers.isScrolling() && !mouseDown && touches === 0) handlers.endScroll();
		}, MOUSE_SCROLL_QUIET_MS);
	};

	const onTouchStart = () => {
		touches++;
		handlers.press();
	};
	const onTouchEnd = () => {
		if (touches === 0) return;
		touches--;
		handlers.release();
	};
	const onPointerDown = (event: PointerEvent) => {
		if (event.pointerType === "touch" || mouseDown) return;
		mouseDown = true;
		handlers.press();
	};
	const onPointerUp = (event: PointerEvent) => {
		if (event.pointerType === "touch" || !mouseDown) return;
		mouseDown = false;
		handlers.release();
		if (handlers.isScrolling()) awaitMouseScrollEnd();
	};
	// A scrollbar drag can lose its pointerup (§17 I4b); the next move shows the button is up.
	const onPointerMove = (event: PointerEvent) => {
		if (mouseDown && event.pointerType !== "touch" && event.buttons === 0) onPointerUp(event);
	};

	const passive = { passive: true };
	viewport.addEventListener("touchstart", onTouchStart, passive);
	viewport.addEventListener("touchend", onTouchEnd, passive);
	viewport.addEventListener("touchcancel", onTouchEnd, passive);
	viewport.addEventListener("pointerdown", onPointerDown);
	view?.addEventListener("pointerup", onPointerUp);
	view?.addEventListener("pointercancel", onPointerUp);
	view?.addEventListener("pointermove", onPointerMove, passive);

	return {
		isPressed: () => touches > 0 || mouseDown,
		scrolled() {
			if (quietTimer !== undefined) awaitMouseScrollEnd();
		},
		scrollEnded: stopQuietWait,
		destroy() {
			stopQuietWait();
			view?.removeEventListener("pointerup", onPointerUp);
			view?.removeEventListener("pointercancel", onPointerUp);
			view?.removeEventListener("pointermove", onPointerMove);
		},
	};
}
