import { isMotionReduced } from "@lesefluss/ui/use-prefers-reduced-motion";
import type { NavigationSink } from "../layouts/layout";

export type ViewMoves = {
	sink: NavigationSink;
	/** Calls `listener` after each scroll end and page turn, the layout's own scroll ends too; returns the stop. */
	subscribe(listener: () => void): () => void;
	/** The view moved where the sink was not told: a selection drag's page turn, or a seek. */
	notify(): void;
};

/**
 * The controller as a layout's sink that also tells when the view came to
 * rest somewhere new, and calls `onUserMove` on the user's own scroll or turn.
 */
export function viewMoves(controller: NavigationSink, onUserMove = () => {}): ViewMoves {
	const listeners = new Set<() => void>();
	const moved = () => {
		for (const listener of listeners) listener();
	};
	return {
		sink: {
			press: () => controller.press(),
			release: () => controller.release(),
			wheel: () => controller.wheel(),
			key: () => controller.key(),
			scroll() {
				controller.scroll();
				onUserMove();
			},
			relayout: () => controller.relayout(),
			scrollEnd(top) {
				controller.scrollEnd(top);
				moved();
			},
			turn(slideMs) {
				controller.turn(slideMs);
				onUserMove();
				moved();
			},
			rested() {
				controller.rested();
				moved();
			},
		},
		subscribe(listener) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		notify: moved,
	};
}

/** One screen on, the way PageDown scrolls: the controller hears a key, then the scroll and its end arrive like any other. */
export function scrollScreen(viewport: HTMLElement, sink: NavigationSink, direction: 1 | -1) {
	sink.key();
	const top = direction * Math.max(viewport.clientHeight * 0.875, viewport.clientHeight - 40);
	viewport.scrollBy({ top, behavior: isMotionReduced() ? "auto" : "smooth" });
}
