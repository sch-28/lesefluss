import { clampWord, decideExternalPosition } from "../../pages/reader/external-position";
import type { PositionRow } from "../../services/db/queries/books";
import { isOwnRevision } from "../../services/position-revisions";
import type { SaveSource } from "../../test-hooks/reader";
import type { PositionController } from "../position/controller";
import type { SaveWriter } from "../position/save-writer";
import { FOLLOW_TOAST_MS, offerPosition } from "./follow-toast";

export type ExternalFollow = {
	/** A row newer than the reader may have seen: from the book query, a stale write, or a pull that
	 * skipped it (`isInDb` false: the DB still holds ours). `canOffer` false: the reader left, no toast. */
	consider(row: PositionRow | null, isInDb: boolean, canOffer?: boolean): void;
	/** The DB now holds `word`, written by this reader. */
	written(word: number, source: SaveSource): void;
	/** A push lowered the row's revision `from` to `to`. */
	lowered(from: number, to: number): void;
	/** A paired device stored `word` at `rev`: the reader follows it silently, but never back behind its own word and never while playback produces. */
	device(word: number, rev: number): void;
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
	const { bookId, wordCount, controller, writer, isShown, now = Date.now } = options;
	let seenRev = options.seenRev;
	let durable = options.durableWord;
	let undo: { word: number; until: number } | null = null;
	let isPlaybackSaveNewest = false;
	const hold = (word: number, rev: number) => {
		durable = word;
		writer.adopt(word, rev);
	};

	return {
		written(word, source) {
			durable = word;
			isPlaybackSaveNewest = source === "rsvp" || source === "read-aloud";
		},
		lowered(from, to) {
			if (writer.lowered(from, to)) seenRev = Math.min(seenRev, to);
		},
		device(word, rev) {
			if (word < 0 || word >= wordCount || rev <= seenRev) return;
			seenRev = rev;
			const ours = controller.word();
			hold(word, rev);
			// Never back behind the reader's word (part 2 §11.2 rule 5, I16b), never under RSVP or the voice (§11.3, A12).
			if (word < ours || controller.playback() !== null || options.isPlayingElsewhere?.()) {
				writer.save(ours, "kept-local");
				if (word > ours && isShown())
					offerPosition(controller, "Newer position from another device", "Go there", word);
				return;
			}
			isPlaybackSaveNewest = false;
			controller.adopt(word);
		},
		consider(row, isInDb, canOffer = true) {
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
				if (theirs === ours) hold(theirs, row.updatedAt);
				return;
			}
			// What the DB holds now, at the row's revision: a save after this builds on it.
			hold(isInDb ? theirs : ours, row.updatedAt);
			if (decision === "keep") {
				writer.save(ours, "kept-local");
				if (canOffer)
					offerPosition(controller, "Newer position from another device", "Go there", theirs);
				return;
			}
			const back = undo && undo.until > now() ? undo.word : ours;
			undo = { word: back, until: now() + FOLLOW_TOAST_MS };
			isPlaybackSaveNewest = false;
			controller.adopt(theirs);
			// Browsing, only the spot Back returns to moved: nothing on screen changed to announce.
			if (!canOffer || !isShown() || controller.browseAnchor() !== null) return;
			offerPosition(controller, "Moved to where you left off on another device", "Undo", back);
		},
	};
}
