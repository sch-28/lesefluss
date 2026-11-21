import { toast } from "../../components/toast";
import { clampWord, decideExternalPosition } from "../../pages/reader/external-position";
import type { PositionRow } from "../../services/db/queries/books";
import { isOwnRevision } from "../../services/position-revisions";
import type { SaveSource } from "../../test-hooks/reader";
import type { PositionController } from "../position/controller";
import type { SaveWriter } from "../position/save-writer";

const TOAST_ID = "external-position";
const TOAST_MS = 10_000;

export type ExternalFollow = {
	/**
	 * A row newer than the reader may have seen: from the book query, a stale
	 * write, or a pull that skipped it (`isInDb` false: the DB still holds ours).
	 */
	consider(row: PositionRow | null, isInDb: boolean): void;
	/** The DB now holds `word`, written by this reader. */
	written(word: number, source: SaveSource): void;
	/** A push lowered the row's revision `from` to `to`. */
	lowered(from: number, to: number): void;
};

/** The legacy reader's rule for a position from another device, over the controller and its writer. */
export function createExternalFollow(options: {
	bookId: string;
	wordCount: number;
	seenRev: number;
	durableWord: number;
	controller: PositionController;
	writer: SaveWriter;
	/** False once the reader left: the session outlives it by the grace period, its toasts must not. */
	isShown: () => boolean;
	/** The Quick RSVP window plays this book: it counts as RSVP playing, as on the legacy reader. */
	isPlayingElsewhere?: () => boolean;
	now?: () => number;
}): ExternalFollow {
	const { bookId, wordCount, controller, writer, isShown } = options;
	const now = options.now ?? Date.now;
	let seenRev = options.seenRev;
	let durable = options.durableWord;
	let undo: { word: number; until: number } | null = null;
	let isPlaybackSaveNewest = false;

	return {
		written(word, source) {
			durable = word;
			isPlaybackSaveNewest = source === "rsvp" || source === "read-aloud";
		},
		lowered(from, to) {
			if (writer.lowered(from, to)) seenRev = Math.min(seenRev, to);
		},
		consider(row, isInDb) {
			if (!row) return;
			const theirs = clampWord(row.wordPosition, wordCount);
			const ours = controller.word();
			const decision = decideExternalPosition(
				{ wordPosition: theirs, updatedAt: row.updatedAt },
				{
					seenRev,
					isOwnRevision: (rev) => isOwnRevision(bookId, rev),
					ourWord: ours,
					hasLocalMove: ours !== durable,
					isRsvpPlaying:
						controller.playback() === "rsvp" || (options.isPlayingElsewhere?.() ?? false),
					isReadAloudPlaying: controller.playback() === "voice",
					isSkippedForPlaybackSave: !isInDb && isPlaybackSaveNewest,
				},
			);
			if (decision === "ignore") return;
			seenRev = Math.max(seenRev, row.updatedAt);
			if (decision === "advance") {
				if (theirs === ours) {
					writer.adopt(theirs, row.updatedAt);
					durable = theirs;
				}
				return;
			}
			// What the DB holds now, at the row's revision: a save after this builds on it.
			durable = isInDb ? theirs : ours;
			writer.adopt(durable, row.updatedAt);
			if (decision === "keep") {
				writer.save(ours, "kept-local");
				toast.info("Newer position from another device", {
					id: TOAST_ID,
					duration: TOAST_MS,
					action: { label: "Go there", onClick: () => controller.navigate(theirs, "jump") },
				});
				return;
			}
			isPlaybackSaveNewest = false;
			const back = undo && undo.until > now() ? undo.word : ours;
			undo = { word: back, until: now() + TOAST_MS };
			controller.adopt(theirs);
			if (!isShown()) return;
			toast.info("Moved to where you left off on another device", {
				id: TOAST_ID,
				duration: TOAST_MS,
				action: { label: "Undo", onClick: () => controller.navigate(back, "jump") },
			});
		},
	};
}
