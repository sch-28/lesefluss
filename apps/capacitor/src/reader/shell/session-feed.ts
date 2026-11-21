import type { BrowseSession } from "../../pages/reader/browse-controller";
import type { PositionController } from "../position/controller";

export type SessionSink = BrowseSession & {
	markActivity(): void;
	/** False while browsing: the sitting counts only reading. */
	setReading(reading: boolean): void;
};

/** Offered after reading resumed at a browsed spot; `undo` puts the position back at the anchor. */
export type NotifyResumed = (word: number, undo: () => void) => void;

/**
 * Feeds the reading sitting from the controller's events, the same calls the
 * legacy reader's BrowseController makes from its settles: a browse rewinds
 * the sitting to the anchor, reading from a new spot ends it, and reading that
 * resumed at the browsed spot is backfilled, with an Undo that discards it.
 */
export function feedSession(
	controller: PositionController,
	sink: SessionSink,
	notifyResumed: NotifyResumed,
): () => void {
	let generation = 0;
	// Only the reader's own settles are reading activity, as in the legacy reader; a jump or an Undo is not.
	const stopMoves = controller.subscribe((_word, source) => {
		if (source === "settle") sink.markActivity();
	});
	const stopBrowse = controller.onBrowse((event) => {
		if (event.kind === "enter") {
			sink.rewind(event.anchor);
			sink.setReading(false);
			return;
		}
		const { anchor, word, how, streak } = event;
		// A committed move ends the sitting even onto the anchor: the reader is about to set a new position.
		if (how === "navigate" || (how !== "back" && word !== anchor)) sink.end();
		sink.setReading(true);
		if (how !== "resumed" || word === anchor) return;
		if (streak) sink.backfill({ from: streak.from, to: word, activeMs: streak.activeMs });
		const offered = generation;
		notifyResumed(word, () => {
			if (offered !== generation || controller.browseAnchor()) return;
			// The backfilled sitting covers a spot the user disowned.
			sink.discard();
			controller.navigate(anchor, "browse");
		});
	});
	return () => {
		generation++;
		stopMoves();
		stopBrowse();
	};
}
