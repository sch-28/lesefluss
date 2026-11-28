import type { PositionController } from "../position/controller";
import type { ExternalFollow } from "./external-follow-types";
import { deferredInGestures } from "./gesture-deferral";
import type { SessionStamps } from "./session-stamps";

/**
 * Part 2 §11.2 rule 3: a paired device's position ahead of the reader waits while a finger, RSVP,
 * the voice or Quick RSVP (`recheck`) holds the position, and is decided when that ends; a later
 * one, or a newer row of another device or from elsewhere on this one, replaces it. Rows wait out gestures alone.
 * A move playback held back (RSVP, Quick RSVP, the voice) never moves the reader on its own: it is only offered (LESE-301).
 */
export function deferredWhileBusy(
	controller: PositionController,
	followNow: ExternalFollow,
	isPlayingElsewhere: () => boolean,
	stamps: SessionStamps,
): ExternalFollow & { recheck(): void } {
	const follow = deferredInGestures(controller, followNow);
	let waiting: { word: number; rev: number; byPlayback: boolean } | null = null;
	const isPlayback = () => controller.playback() !== null || isPlayingElsewhere();
	const decide = () => {
		if (waiting === null || controller.inGesture() || controller.playback() || isPlayingElsewhere())
			return;
		const { word, byPlayback } = waiting;
		waiting = null;
		if (byPlayback) follow.offerDevice(word);
		else follow.adoptDevice(word);
	};
	controller.onGestureEnd(decide);
	controller.onPlaybackEnd(decide);
	return {
		...follow,
		recheck: decide,
		consider(row, isInDb, canOffer) {
			if (row && waiting && row.updatedAt > waiting.rev && stamps.isOthers(row.updatedAt))
				waiting = null;
			follow.consider(row, isInDb, canOffer);
		},
		device(word, rev) {
			const seen = follow.device(word, rev);
			if (seen === "seen") return seen;
			waiting = seen === "ahead" ? { word, rev, byPlayback: isPlayback() } : null;
			decide();
			return seen;
		},
	};
}
