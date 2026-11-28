import { clampWord, decideExternalPosition } from "../../pages/reader/external-position";
import type { PositionController } from "../position/controller";
import type { SaveWriter } from "../position/save-writer";
import type { ExternalFollow } from "./external-follow-types";
import { dismissPosition, FOLLOW_TOAST_MS, offerPosition } from "./follow-toast";
import type { SessionStamps } from "./session-stamps";

/** The legacy reader's rule for a position from another device, over the controller and its writer. */
export function createExternalFollow(options: {
	wordCount: number;
	seenRev: number;
	durableWord: number;
	controller: PositionController;
	writer: SaveWriter;
	/** False once the reader left: the session outlives it by the grace period, its toasts must not. */
	isShown: () => boolean;
	stamps: SessionStamps;
	/** The Quick RSVP window plays this book: it counts as RSVP playing, as on the legacy reader. */
	isPlayingElsewhere?: () => boolean;
	now?: () => number;
}): ExternalFollow {
	const { wordCount, controller, writer, isShown, now = Date.now } = options;
	let seenRev = options.seenRev;
	let durable = options.durableWord;
	let undo: { word: number; until: number } | null = null;
	let isPlaybackSaveNewest = false;
	const hold = (word: number, rev: number) => {
		durable = word;
		writer.adopt(word, rev);
	};
	// The reader moving on from an adopt ends its Undo; a scroll it did not make does not.
	controller.subscribe((_, source) => {
		if (!undo || source === "adopted" || source === "foreign-scroll") return;
		const shown = undo.until > now();
		undo = null;
		if (shown) dismissPosition();
	});

	return {
		written(word, source) {
			durable = word;
			isPlaybackSaveNewest = source === "rsvp" || source === "read-aloud";
		},
		lowered(from, to) {
			if (writer.lowered(from, to)) seenRev = Math.min(seenRev, to);
		},
		device(word, rev) {
			if (word < 0 || word >= wordCount || rev <= seenRev) return "seen";
			seenRev = rev;
			const ours = controller.word();
			hold(word, rev);
			if (word >= ours) return "ahead";
			writer.save(ours, "kept-local");
			return "behind";
		},
		adoptDevice(word) {
			if (word < controller.word()) return;
			isPlaybackSaveNewest = false;
			controller.adopt(word);
		},
		offerDevice(word) {
			if (word <= controller.word() || !isShown()) return;
			offerPosition(controller, "Newer position from another device", "Go there", word, true);
		},
		consider(row, isInDb, canOffer = true) {
			if (!row) return;
			const theirs = clampWord(row.wordPosition, wordCount);
			const ours = controller.word();
			// Rows from this device's other writers follow the rules of another device's, silently.
			const isFromElsewhere = options.stamps.isFromElsewhereOnDevice(row.updatedAt);
			const lastWritten = isFromElsewhere ? (options.stamps.lastWord() ?? durable) : durable;
			const decision = decideExternalPosition(
				{ wordPosition: theirs, updatedAt: row.updatedAt },
				{
					seenRev,
					isOwnRevision: (rev) => !options.stamps.isOthers(rev),
					ourWord: ours,
					hasLocalMove: ours !== lastWritten,
					isRsvpPlaying:
						(controller.playback() === "rsvp" && controller.isPlaying()) ||
						(options.isPlayingElsewhere?.() ?? false),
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
			const isOffered = canOffer && !isFromElsewhere;
			// What the DB holds now, at the row's revision: a save after this builds on it.
			hold(isInDb ? theirs : ours, row.updatedAt);
			if (decision === "keep") {
				undo = null;
				writer.save(ours, "kept-local");
				if (isOffered)
					offerPosition(controller, "Newer position from another device", "Go there", theirs);
				return;
			}
			const back = undo && undo.until > now() ? undo.word : ours;
			undo = { word: back, until: now() + FOLLOW_TOAST_MS };
			isPlaybackSaveNewest = false;
			// A pick made elsewhere on this device is where the reader opens, browsing or not.
			if (isFromElsewhere) controller.navigate(theirs, "adopted");
			else controller.adopt(theirs);
			// Browsing, only the spot Back returns to moved: nothing on screen changed to announce.
			if (!isOffered || !isShown() || controller.browseAnchor() !== null) return;
			offerPosition(controller, "Moved to where you left off on another device", "Undo", back);
		},
	};
}
