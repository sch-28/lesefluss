import type { PositionRow } from "../../services/db/queries/books";
import type { PositionController } from "../position/controller";
import type { ExternalFollow } from "./external-follow-types";

/**
 * Part 2 §11.2 rule 3: a row that comes in during a gesture, or while a turn's settle is still on
 * its way, is decided when that ends, by what the reader holds then; a newer row replaces the one waiting.
 */
export function deferredInGestures(
	controller: PositionController,
	follow: ExternalFollow,
): ExternalFollow {
	let waiting: { row: PositionRow; isInDb: boolean } | null = null;
	controller.onGestureEnd((flushed) => {
		const pull = waiting;
		waiting = null;
		// A flush ended it (a leave, a suspend, a view swap): no toast over a reader that may be gone.
		if (pull) follow.consider(pull.row, pull.isInDb, !flushed);
	});
	return {
		...follow,
		consider(row, isInDb) {
			if (!row) return;
			if (!controller.inGesture() && !controller.isSettling()) return follow.consider(row, isInDb);
			if (!waiting || row.updatedAt >= waiting.row.updatedAt) waiting = { row, isInDb };
		},
	};
}
