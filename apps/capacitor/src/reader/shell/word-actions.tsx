import { BookOpenText, PictureInPicture } from "lucide-react";
import { closeMini, isMiniAvailable } from "@/pages/mini/open-mini";
import type { ReaderMenuItem } from "@/pages/reader/more-menu";
import { IS_READ_ALOUD_SUPPORTED } from "@/services/tts";
import { autoScrollItems } from "./auto-scroll-controls";
import type { Playback } from "./use-playback";

/** The controls of a view of words; page view has none of them. */
export type WordControls = {
	playback: Playback;
	bookmark: { isOnScreen: boolean; toggle: () => void };
	quickRsvp: { isAttached: boolean; open: () => void };
	onSearch: () => void;
};

/** What a view of words adds to the reader's action list. */
export function wordActions({ playback, bookmark, onSearch }: WordControls, disabled: boolean) {
	const { voice, rsvp } = playback;
	const isListening = voice.status !== "off";
	return {
		rsvp: {
			...(rsvp && { label: "Switch to standard reader", icon: BookOpenText, isActive: true }),
			onSelect: rsvp ? playback.exitRsvp : playback.enterRsvp,
			disabled,
		},
		bookmark: { ...bookmarkState(bookmark.isOnScreen), onSelect: bookmark.toggle, disabled },
		// Opens and closes read-aloud as a whole; play and pause live in its controls. RSVP has its own Listen.
		listen: IS_READ_ALOUD_SUPPORTED
			? {
					label: isListening ? "Stop listening" : "Listen",
					isActive: isListening,
					isHeld: !!rsvp,
					onSelect: isListening ? voice.stop : () => void voice.toggle(),
					disabled,
				}
			: null,
		search: { onSelect: onSearch, disabled },
	};
}

export const bookmarkState = (isOnScreen: boolean) => ({
	hint: isOnScreen ? "Remove bookmark here" : "Bookmark here",
	isPressed: isOnScreen,
	isActive: isOnScreen,
});

/** The ⋯ rows only a view of words has. */
export function wordMenuItems(
	{ playback, quickRsvp }: WordControls,
	disabled: boolean,
): ReaderMenuItem[] {
	const mini: ReaderMenuItem = {
		label: quickRsvp.isAttached ? "Quick RSVP · on" : "Quick RSVP",
		icon: PictureInPicture,
		onSelect: quickRsvp.isAttached ? closeMini : quickRsvp.open,
		disabled,
	};
	return [...autoScrollItems(playback.autoScroll, disabled), ...(isMiniAvailable() ? [mini] : [])];
}
