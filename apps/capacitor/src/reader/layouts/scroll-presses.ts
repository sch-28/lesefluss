import { watchMousePresses } from "./mouse-presses";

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
	/** A finger or a mouse button is down on the view, or a middle-click autoscroll runs. */
	isPressed(): boolean;
	/** Call on each user scroll and on each scrollend, saying whether that end is the layout's own scroll's. */
	scrolled(): void;
	scrollEnded(own: boolean): void;
	destroy(): void;
};

/**
 * Fingers and the mouse button on the scroll view, as press and release. A
 * touch presses by its touch events alone: the browser cancels the pointer at a
 * pan's start (§17 I2j).
 */
export function watchScrollPresses(viewport: HTMLElement, handlers: PressHandlers): ScrollPresses {
	let touches = 0;
	let quietTimer: ReturnType<typeof setTimeout> | undefined;

	const stopQuietWait = () => {
		clearTimeout(quietTimer);
		quietTimer = undefined;
	};
	const awaitMouseScrollEnd = () => {
		clearTimeout(quietTimer);
		quietTimer = setTimeout(() => {
			quietTimer = undefined;
			if (handlers.isScrolling() && !isPressed()) handlers.endScroll();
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
	const mouse = watchMousePresses(viewport, {
		press: handlers.press,
		release() {
			handlers.release();
			if (handlers.isScrolling()) awaitMouseScrollEnd();
		},
	});
	const isPressed = () => touches > 0 || mouse.isPressed();

	const passive = { passive: true };
	viewport.addEventListener("touchstart", onTouchStart, passive);
	viewport.addEventListener("touchend", onTouchEnd, passive);
	viewport.addEventListener("touchcancel", onTouchEnd, passive);

	return {
		isPressed,
		scrolled() {
			mouse.scrolled();
			if (quietTimer !== undefined) awaitMouseScrollEnd();
		},
		scrollEnded(own) {
			if (!own) mouse.endAutoscroll();
			stopQuietWait();
		},
		destroy() {
			stopQuietWait();
			mouse.destroy();
		},
	};
}
