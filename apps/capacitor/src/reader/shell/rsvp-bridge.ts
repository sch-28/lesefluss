import type { PositionController } from "../position/controller";
import type { RsvpOwner } from "../position/owners";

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
