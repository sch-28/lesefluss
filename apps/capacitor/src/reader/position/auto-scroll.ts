/**
 * Auto-scroll owns the position from `controller.autoScroll()` until it stops: the reader's press,
 * wheel, key or move, or `stop()`. It never browses; the word at rest is saved (§17 I26).
 */
export type AutoScrollOwner = {
	/** The view scrolled on: its word is kept, saved at most once per `OWNER_SAVE_MS`. */
	moved(): void;
	/** Saves the word on screen and hands the position back to the view. */
	stop(): void;
	/** False once the reader's input or another owner ended it. */
	isCurrent(): boolean;
};

export type AutoScrolls = {
	/** Null unless the view owns the position (RSVP and the voice hold it); browsing, it reads from the browsed spot. */
	autoScroll(): AutoScrollOwner | null;
};

/** A playback owner's handle: each call does nothing once a later owner took the position. */
export function ownerHandle<H extends Record<string, (...args: never[]) => void>>(
	isCurrent: () => boolean,
	handlers: H,
): H & { isCurrent(): boolean } {
	const gated = Object.entries(handlers).map(([name, act]) => [
		name,
		(...args: never[]) => {
			if (isCurrent()) act(...args);
		},
	]);
	return { ...(Object.fromEntries(gated) as H), isCurrent };
}
