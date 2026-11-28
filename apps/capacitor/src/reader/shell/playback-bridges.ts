import type { PositionController } from "../position/controller";
import type { MoveVoice, VoiceOwner } from "../position/owners";

export type VoiceStatus = "off" | "playing" | "paused";

export type VoiceBridge = {
	/** Read aloud is about to speak: a first start takes the position, a restart plays on. */
	starting(): void;
	spoken(word: number): void;
	/** A sentence skip: paused and unmoved, the word it lands on is the reader's own move, as in the classic reader. */
	skipping(): void;
	/** The pause is on its way: the voice holds the spoken word and no longer moves on a jump. */
	pausing(): void;
	/**
	 * The voice's status changed. On a resume, returns the word to read on from
	 * when it is not the spoken one (the reader moved while it was paused).
	 */
	status(next: VoiceStatus, spokenWord: number | null): number | null;
	stop(): void;
	/** Holds the position: from the first start until off, paused included. */
	isOn(): boolean;
};

/** Read aloud's session into the controller's voice owner, from the first start until it is off. */
export function createVoiceBridge(
	controller: PositionController,
	moveVoice: MoveVoice,
	follows?: () => boolean,
): VoiceBridge {
	let owner: VoiceOwner | null = null;
	let current: VoiceStatus = "off";
	let isPausedSkip = false;
	let pausedAt: number | null = null;
	const stop = () => {
		owner?.stop();
		owner = null;
		current = "off";
	};
	return {
		starting() {
			if (owner) owner.resume();
			else owner = controller.voice(moveVoice, follows);
		},
		spoken(word) {
			if (!isPausedSkip) return owner?.spoken(word);
			isPausedSkip = false;
			const following = follows?.() ?? true;
			// Once the reader moved while paused, the view is theirs: the skip moves only the voice.
			if (!owner || (following && controller.browseAnchor()) || controller.word() !== pausedAt)
				return;
			if (following) controller.navigate(word, "read-aloud");
			else controller.adopt(word);
			pausedAt = word;
		},
		skipping() {
			isPausedSkip = current === "paused";
		},
		pausing: () => owner?.pause(),
		status(next, spokenWord) {
			isPausedSkip = false;
			const was = current;
			current = next;
			if (!owner) return null;
			if (next === "off") stop();
			else if (next === "paused") {
				owner.pause();
				pausedAt = controller.word();
			} else if (was === "paused") {
				const from = owner.resume();
				return from === spokenWord ? null : from;
			}
			return null;
		},
		stop,
		isOn: () => owner !== null,
	};
}

/** The classic reader's Read from here: the voice reads on from the browsed spot, paused or not. */
export function readFromHere(
	controller: PositionController | undefined,
	voice: { status: VoiceStatus; toggle(): unknown },
) {
	controller?.readFromHere();
	if (voice.status === "paused") void voice.toggle();
}
