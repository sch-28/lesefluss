import type { PositionController } from "../position/controller";
import type { RsvpOwner, RsvpScreen } from "../position/owners";

export type RsvpBridge = {
	enter(): void;
	report(word: number, isPlaying: boolean): void;
	exit(): void;
	isOn(): boolean;
};

/** RSVP's reports into its owner, dropped before its exit saves: RsvpView's unmount report changes
 * nothing. With RSVP audio the voice holds the position, and a step is a move it reads on from. */
export function createRsvpBridge(
	controller: PositionController,
	isVoiceOn = () => false,
	screen?: RsvpScreen,
) {
	let isOn = false;
	let isShowing = false;
	let owner: RsvpOwner | null = null;
	// RSVP's pause reports its word back; a word the controller shows it is the controller's commit.
	const quietScreen: RsvpScreen | undefined = screen && {
		show(word) {
			isShowing = true;
			try {
				screen.show(word);
			} finally {
				isShowing = false;
			}
		},
		isPlaying: screen.isPlaying,
	};
	const current = () => {
		if (!owner?.isCurrent()) owner = controller.rsvp(quietScreen);
		return owner;
	};
	return {
		enter() {
			if (isVoiceOn()) controller.back();
			else if (!isOn) current();
			isOn = true;
		},
		report(word, isPlaying) {
			if (!isOn || isShowing) return;
			// Following the voice and pausing under it report the spoken word itself.
			if (!isVoiceOn()) current()[isPlaying ? "word" : "jump"](word);
			else if (word !== controller.word()) controller.navigate(word, "rsvp");
		},
		exit() {
			isOn = false;
			const leaving = owner;
			owner = null;
			leaving?.exit();
		},
		isOn: () => isOn,
	} satisfies RsvpBridge;
}
