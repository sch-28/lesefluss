export type MousePresses = {
	/** A mouse button is down, or a middle-click autoscroll is running. */
	isPressed(): boolean;
	/** Call on each user scroll. */
	scrolled(): void;
	/** A scroll ended that the layout did not make: any autoscroll is over. */
	endAutoscroll(): void;
	destroy(): void;
};

/**
 * The mouse on the scroll view, as press and release.
 *
 * Chromium's middle-click autoscroll (§17 I4c), recorded in Chromium with
 * MiddleClickAutoscroll on: the middle click's pointerdown and pointerup, then
 * scrolls with no button down once the mouse moves; a click stops it with its
 * pointerup alone (the pointerdown never reaches the page), Esc with no keydown,
 * and a scrollend follows either. A middle click that starts no autoscroll gets
 * an auxclick instead. The user steers the autoscroll with the mouse, so it holds
 * a press from the first move to its end, and a scroll the reader makes meanwhile
 * meets the rules a held finger meets. A middle click with no move holds nothing.
 */
export function watchMousePresses(
	viewport: HTMLElement,
	on: { press(): void; release(): void },
): MousePresses {
	const view = viewport.ownerDocument.defaultView;
	let down = false;
	let scrolledInPress = false;
	let autoscroll: "off" | "armed" | "held" = "off";

	const endAutoscroll = () => {
		const held = autoscroll === "held";
		autoscroll = "off";
		if (held) on.release();
	};

	const onPointerDown = (event: PointerEvent) => {
		if (event.pointerType === "touch" || down) return;
		endAutoscroll();
		down = true;
		scrolledInPress = false;
		on.press();
	};
	const onPointerUp = (event: PointerEvent) => {
		if (event.pointerType === "touch") return;
		if (!down) return endAutoscroll();
		down = false;
		on.release();
		if (event.button === 1 && !scrolledInPress) autoscroll = "armed";
	};
	const onPointerMove = (event: PointerEvent) => {
		if (event.pointerType === "touch" || event.buttons !== 0) return;
		// A scrollbar drag can lose its pointerup (§17 I4b); the next move shows the button is up.
		if (down) onPointerUp(event);
		else if (autoscroll === "armed") {
			autoscroll = "held";
			on.press();
		}
	};
	const onAuxClick = () => {
		if (autoscroll === "armed") autoscroll = "off";
	};
	// An autoscroll stopped before it scrolled sends no scrollend.
	const onHidden = () => {
		if (viewport.ownerDocument.visibilityState === "hidden") endAutoscroll();
	};

	viewport.addEventListener("pointerdown", onPointerDown);
	view?.addEventListener("pointerup", onPointerUp);
	view?.addEventListener("pointercancel", onPointerUp);
	view?.addEventListener("pointermove", onPointerMove, { passive: true });
	view?.addEventListener("auxclick", onAuxClick);
	view?.addEventListener("blur", endAutoscroll);
	viewport.ownerDocument.addEventListener("visibilitychange", onHidden);

	return {
		isPressed: () => down || autoscroll === "held",
		scrolled() {
			if (down) scrolledInPress = true;
		},
		endAutoscroll,
		destroy() {
			view?.removeEventListener("pointerup", onPointerUp);
			view?.removeEventListener("pointercancel", onPointerUp);
			view?.removeEventListener("pointermove", onPointerMove);
			view?.removeEventListener("auxclick", onAuxClick);
			view?.removeEventListener("blur", endAutoscroll);
			viewport.ownerDocument.removeEventListener("visibilitychange", onHidden);
		},
	};
}
