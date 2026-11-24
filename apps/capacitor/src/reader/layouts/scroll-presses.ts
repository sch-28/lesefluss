import { watchMousePresses } from "./mouse-presses";
import { watchTouchPresses } from "./touch-presses";

/** Chrome fires no scrollend after a selection drag's autoscroll (§17 I4d): a mouse scroll quiet this long has ended. */
export const MOUSE_SCROLL_QUIET_MS = 300;
/** Part 3 §15: where the browser has no scrollend at all, a scroll quiet this long and this many frames has ended. */
export const OWN_DEBOUNCE_MS = 150;
export const QUIET_FRAMES = 2;

const afterFrames = (frames: number, run: () => void): unknown =>
	frames === 0 ? run() : requestAnimationFrame(() => afterFrames(frames - 1, run));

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
 * Fingers and the mouse button on the scroll view, as press and release, and the
 * end of a scroll no scrollend reports. A touch presses by its touch events
 * alone: the browser cancels the pointer at a pan's start (§17 I2j).
 */
export function watchScrollPresses(viewport: HTMLElement, handlers: PressHandlers): ScrollPresses {
	const hasScrollEnd = "onscrollend" in (viewport.ownerDocument.defaultView ?? window);
	let quietTimer: ReturnType<typeof setTimeout> | undefined;
	let quietToken = 0;
	let mouseQuiet = false;

	const stopQuietWait = () => {
		clearTimeout(quietTimer);
		quietTimer = undefined;
		quietToken++;
		mouseQuiet = false;
	};
	// Ends the scroll only while it still moves and nothing is pressed, so never twice for one scroll.
	const awaitQuiet = () => {
		clearTimeout(quietTimer);
		const token = ++quietToken;
		const run = () => {
			if (token !== quietToken) return;
			quietTimer = undefined;
			mouseQuiet = false;
			if (handlers.isScrolling() && !isPressed()) handlers.endScroll();
		};
		quietTimer = mouseQuiet
			? setTimeout(run, MOUSE_SCROLL_QUIET_MS)
			: setTimeout(() => afterFrames(QUIET_FRAMES, run), OWN_DEBOUNCE_MS);
	};

	const touch = watchTouchPresses(viewport, {
		press: handlers.press,
		release() {
			handlers.release();
			if (!hasScrollEnd && handlers.isScrolling() && !isPressed()) awaitQuiet();
		},
	});
	const mouse = watchMousePresses(viewport, {
		press: handlers.press,
		release() {
			handlers.release();
			if (!handlers.isScrolling()) return;
			mouseQuiet = true;
			awaitQuiet();
		},
	});
	const isPressed = () => touch.isPressed() || mouse.isPressed();

	return {
		isPressed,
		scrolled() {
			mouse.scrolled();
			if (quietTimer !== undefined || !hasScrollEnd) awaitQuiet();
		},
		scrollEnded(own) {
			if (!own) mouse.endAutoscroll();
			stopQuietWait();
		},
		destroy() {
			stopQuietWait();
			touch.destroy();
			mouse.destroy();
		},
	};
}
