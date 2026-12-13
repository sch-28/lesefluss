type TouchListener = (bookIds: readonly string[]) => void;
type PauseListener = (paused: boolean) => void;

let touchListener: TouchListener | null = null;
let pauseListener: PauseListener | null = null;

/**
 * Tells the book text index that these books' text changed or went away. A
 * nudge only: without a listener (tests, the index not loaded) it does
 * nothing, and the index's reconcile on the next start finds the change.
 */
export function touchBookText(...bookIds: string[]): void {
	if (touchListener && bookIds.length > 0) touchListener(bookIds);
}

/** Holds indexing while RSVP plays, so no batch competes with its timer. */
export function pauseTextIndex(paused: boolean): void {
	pauseListener?.(paused);
}

export function onTextIndexSignals(listeners: {
	touch: TouchListener;
	pause: PauseListener;
}): () => void {
	touchListener = listeners.touch;
	pauseListener = listeners.pause;
	return () => {
		if (touchListener === listeners.touch) touchListener = null;
		if (pauseListener === listeners.pause) pauseListener = null;
	};
}
