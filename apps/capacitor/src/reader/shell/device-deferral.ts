import { isOwnRevision } from "../../services/position-revisions";
import type { PositionController } from "../position/controller";
import type { ExternalFollow } from "./external-follow";
import { deferredInGestures } from "./gesture-deferral";

/**
 * Part 2 §11.2 rule 3: a paired device's position ahead of the reader waits while a finger, RSVP,
 * the voice or Quick RSVP (`recheck`) holds the position, and is decided when that ends; a later
 * one, or a newer row of another device, replaces it. Rows wait out gestures alone.
 */
export function deferredWhileBusy(
	bookId: string,
	controller: PositionController,
	followNow: ExternalFollow,
	isPlayingElsewhere: () => boolean,
): ExternalFollow & { recheck(): void } {
	const follow = deferredInGestures(controller, followNow);
	let waiting: { word: number; rev: number } | null = null;
	const isBusy = () =>
		controller.inGesture() || controller.playback() !== null || isPlayingElsewhere();
	const decide = () => {
		if (waiting === null || isBusy()) return;
		const { word } = waiting;
		waiting = null;
		follow.adoptDevice(word);
	};
	controller.onGestureEnd(decide);
	controller.onPlaybackEnd(decide);
	return {
		...follow,
		recheck: decide,
		consider(row, isInDb, canOffer) {
			if (row && waiting && row.updatedAt > waiting.rev && !isOwnRevision(bookId, row.updatedAt))
				waiting = null;
			follow.consider(row, isInDb, canOffer);
		},
		device(word, rev) {
			const seen = follow.device(word, rev);
			if (seen === "seen") return seen;
			waiting = seen === "ahead" ? { word, rev } : null;
			decide();
			return seen;
		},
	};
}
