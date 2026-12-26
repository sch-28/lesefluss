import { placeAt, type StripGeometry, type StripPlace } from "./strip-geometry";
import { createStripHandle, type StripHandle } from "./strip-handle";

/** Keeps the place at the top while the user scrolls a drawing, no such scroll a move (LESE-413.8);
 * `release` scrolls back to it unless a `stay` keeps the view where the user scrolled (LESE-412.1). */
export type StripHold = {
	hold(): void;
	release(): void;
	isHeld(): boolean;
	/** The view's own move: a scroll, or while held a move of the kept place; returns the top it lands at. */
	aim(top: number): number;
	/** The top the view reads its place from: the held place's while held, else the scroll's. */
	top(): number;
	/** Calls `on.hold` as a hold begins, and `on.stay` as it ends on a view the user scrolled since the kept place was set: true keeps the view there. Returns the stop. */
	onHold(on: { hold?(): void; stay?(held: StripPlace): boolean }): () => void;
};

export type HeldStrip = StripHandle & StripHold;

export function withHold(strip: StripHandle, geometry: () => StripGeometry): HeldStrip {
	let [held, heldAt]: [StripPlace | null, number] = [null, 0];
	const listeners = new Set<Parameters<StripHold["onHold"]>[0]>();
	return {
		...strip,
		placeAtTop: () => held ?? strip.placeAtTop(),
		hold() {
			if (held) return;
			// A glide still under way stops where it is, so the drawing is on what the user sees (LESE-413.11).
			strip.viewport.scrollTo({ top: strip.viewport.scrollTop });
			held = strip.placeAtTop();
			heldAt = strip.viewport.scrollTop;
			for (const on of listeners) on.hold?.();
		},
		onHold(on) {
			listeners.add(on);
			return () => listeners.delete(on);
		},
		release() {
			const place = held;
			held = null;
			if (!place) return;
			const stays = Math.abs(strip.viewport.scrollTop - heldAt) >= 1;
			if (!stays || ![...listeners].some((on) => on.stay?.(place)))
				strip.scrollTo(strip.yOf(place));
		},
		isHeld: () => held !== null,
		aim(top) {
			if (!held) return strip.scrollTo(top);
			const to = Math.max(0, Math.min(top, strip.pagesMaxTop()));
			[held, heldAt] = [placeAt(geometry(), to), strip.viewport.scrollTop];
			return to;
		},
		top: () => (held ? strip.yOf(held) : strip.viewport.scrollTop),
	};
}

export function createHeldStrip(...args: Parameters<typeof createStripHandle>): HeldStrip {
	return withHold(createStripHandle(...args), args[1]);
}
