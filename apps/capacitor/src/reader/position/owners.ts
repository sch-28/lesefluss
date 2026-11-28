import {
	createLongMoveDetector,
	createReadingResumeDetector,
	type ReadingStreak,
} from "../../pages/reader/browse-detector";

export type { ReadingStreak };

/**
 * RSVP owns the position from `controller.rsvp()` until `exit()`. A handle
 * whose turn is over (a later owner took the position) changes nothing.
 */
export type RsvpOwner = {
	/** The word on screen while playing; saved at most once per `OWNER_SAVE_MS`. */
	word(word: number): void;
	/** A step, scrub or picked word: saved at once. */
	jump(word: number): void;
	/** Saves the last word shown. */
	pause(): void;
	/** Saves the last word and hands the position back to the view, which shows it. */
	exit(): void;
	/** Whether this handle still holds the position (the voice can take it while RSVP shows). */
	isCurrent(): boolean;
};

/** RSVP's own screen, for a move the reader commits to while it shows. */
export type RsvpScreen = {
	/** Shows `word`, paused, without a report back. */
	show(word: number): void;
	isPlaying(): boolean;
};

/**
 * Read aloud owns the position from `controller.voice()` until `stop()`,
 * paused included. A user scroll while it plays detaches the view (browse
 * anchored at the spoken word) instead of moving the position.
 */
export type VoiceOwner = {
	/** The word being spoken; saved at most once per `OWNER_SAVE_MS`, followed on screen unless detached. */
	spoken(word: number): void;
	/** Saves the last spoken word; the view's own moves then save as the reader's spot. */
	pause(): void;
	/** Returns the word the voice goes on from: the spoken word when detached, else the reader's word. */
	resume(): number;
	/** Saves the last spoken word; a detached view stays in browse anchored at it. */
	stop(): void;
};

/** Moves the voice to a word the reader chose (a jump, Read from here while detached). */
export type MoveVoice = (word: number) => void;

export type Owner =
	| { kind: "view" }
	| { kind: "rsvp"; token: number; screen?: RsvpScreen }
	| { kind: "voice"; token: number; playing: boolean; detached: boolean; moveVoice: MoveVoice };

/** Telling skimming from reading by pace: the legacy reader's browse detectors, unchanged. */
export function createBrowseDetectors(now: () => number, skims = true) {
	const longMove = createLongMoveDetector();
	const resume = createReadingResumeDetector();
	return {
		/** The anchor when this settle completes a move too fast to be reading. */
		skimAnchor: (from: number, to: number) => (skims ? longMove.record(from, to, now()) : null),
		/** The streak read at the browsed spot once reading has resumed there, else null. */
		readingResumed: (from: number, to: number) => resume.record(from, to, now()),
		reset() {
			longMove.reset();
			resume.reset();
		},
	};
}
