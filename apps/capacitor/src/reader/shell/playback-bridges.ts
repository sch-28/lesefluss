import type { PositionController } from "../position/controller";
import type { MoveVoice, RsvpOwner, VoiceOwner } from "../position/owners";

export type RsvpBridge = {
	enter(): void;
	/** RsvpView's `onPositionChange`. */
	report(word: number, isPlaying: boolean): void;
	exit(): void;
	isOn(): boolean;
};

/**
 * RSVP's word reports into the controller's RSVP owner. The owner is dropped
 * before its exit saves, so the report RsvpView's unmount flushes after the
 * switch (its old word) changes nothing.
 */
export function createRsvpBridge(controller: PositionController): RsvpBridge {
	let owner: RsvpOwner | null = null;
	return {
		enter() {
			owner ??= controller.rsvp();
		},
		report(word, isPlaying) {
			if (!owner) return;
			if (isPlaying) owner.word(word);
			else owner.jump(word);
		},
		exit() {
			const leaving = owner;
			owner = null;
			leaving?.exit();
		},
		isOn: () => owner !== null,
	};
}

export type VoiceStatus = "off" | "playing" | "paused";

export type VoiceBridge = {
	/** Read aloud is about to speak: a first start takes the position, a restart plays on. */
	starting(): void;
	spoken(word: number): void;
	/**
	 * The voice's status changed. On a resume, returns the word to read on from
	 * when it is not the spoken one (the reader moved while it was paused).
	 */
	status(next: VoiceStatus, spokenWord: number | null): number | null;
	stop(): void;
};

/** Read aloud's session into the controller's voice owner, from the first start until it is off. */
export function createVoiceBridge(
	controller: PositionController,
	moveVoice: MoveVoice,
): VoiceBridge {
	let owner: VoiceOwner | null = null;
	let current: VoiceStatus = "off";
	const stop = () => {
		owner?.stop();
		owner = null;
		current = "off";
	};
	return {
		starting() {
			if (owner) owner.resume();
			else owner = controller.voice(moveVoice);
		},
		spoken: (word) => owner?.spoken(word),
		status(next, spokenWord) {
			const was = current;
			current = next;
			if (!owner) return null;
			if (next === "off") stop();
			else if (next === "paused") owner.pause();
			else if (was === "paused") {
				const from = owner.resume();
				return from === spokenWord ? null : from;
			}
			return null;
		},
		stop,
	};
}
