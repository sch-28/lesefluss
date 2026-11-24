import { onLoweredRevision, onMissedPosition } from "../../services/position-revisions";
import type { PositionController } from "../position/controller";
import type { ExternalFollow } from "./external-follow-types";
import { onSuspend } from "./on-suspend";

/** The app-wide position signals one open book listens to; returns the unsubscribe. */
export function listenForPositionSignals(
	bookId: string,
	follow: ExternalFollow,
	controller: PositionController,
): () => void {
	const stops = [
		onMissedPosition((id, row) => {
			if (id === bookId) follow.consider(row, false);
		}),
		onLoweredRevision((id, from, to) => {
			if (id === bookId) follow.lowered(from, to);
		}),
		onSuspend(() => void controller.flush()),
	];
	return () => {
		for (const stop of stops) stop();
	};
}
