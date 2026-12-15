import { placeAt, type StripGeometry, type StripPlace } from "./strip-geometry";
import { createStripHandle, type StripHandle } from "./strip-handle";

/**
 * Keeps the place at the top while the user scrolls a drawing (LESE-413.8): no such scroll is a
 * move, the place at the top stays the kept one, and `release` scrolls back to it.
 */
export type StripHold = {
	hold(): void;
	release(): void;
	isHeld(): boolean;
	/** The view's own move: a scroll, or while held a move of the kept place; returns the top it lands at. */
	aim(top: number): number;
	/** The top the view reads its place from: the held place's while held, else the scroll's. */
	top(): number;
	/** Calls `listener` as a hold begins; returns the stop. */
	onHold(listener: () => void): () => void;
};

export type HeldStrip = StripHandle & StripHold;

export function withHold(strip: StripHandle, geometry: () => StripGeometry): HeldStrip {
	let held: StripPlace | null = null;
	const holds = new Set<() => void>();
	return {
		...strip,
		placeAtTop: () => held ?? strip.placeAtTop(),
		hold() {
			if (held) return;
			// A glide still under way stops where it is, so the drawing is on what the user sees (LESE-413.11).
			strip.viewport.scrollTo({ top: strip.viewport.scrollTop });
			held = strip.placeAtTop();
			for (const listener of holds) listener();
		},
		onHold(listener) {
			holds.add(listener);
			return () => holds.delete(listener);
		},
		release() {
			const place = held;
			held = null;
			if (place) strip.scrollTo(strip.yOf(place));
		},
		isHeld: () => held !== null,
		aim(top) {
			if (!held) return strip.scrollTo(top);
			const to = Math.max(0, Math.min(top, strip.pagesMaxTop()));
			held = placeAt(geometry(), to);
			return to;
		},
		top: () => (held ? strip.yOf(held) : strip.viewport.scrollTop),
	};
}

export function createHeldStrip(...args: Parameters<typeof createStripHandle>): HeldStrip {
	return withHold(createStripHandle(...args), args[1]);
}
