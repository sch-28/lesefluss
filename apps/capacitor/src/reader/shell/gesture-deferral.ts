import type { PositionRow } from "../../services/db/queries/books";
import type { PositionController } from "../position/controller";
import type { ExternalFollow as Follow } from "./external-follow-types";

/**
 * Part 2 §11.2 rule 3: a row that comes in during a gesture, or while a turn's settle is on its way,
 * waits for its end and is decided by what the reader holds then; a newer row replaces it, a save of
 * the reader's landing over it drops it, and a flush ending it (a leave, a suspend) offers no toast.
 */
export function deferredInGestures(controller: PositionController, follow: Follow): Follow {
	let waiting: { row: PositionRow; isInDb: boolean } | null = null;
	controller.onGestureEnd((flushed) => {
		const pull = waiting;
		waiting = null;
		if (pull) follow.consider(pull.row, pull.isInDb, !flushed);
	});
	return {
		...follow,
		written(word, source, over) {
			if (waiting && waiting.row.updatedAt <= over) waiting = null;
			follow.written(word, source, over);
		},
		consider(row, isInDb) {
			const busy = controller.inGesture() || controller.isSettling();
			if (!row || !busy) return follow.consider(row, isInDb);
			if (!waiting || row.updatedAt >= waiting.row.updatedAt) waiting = { row, isInDb };
		},
	};
}
