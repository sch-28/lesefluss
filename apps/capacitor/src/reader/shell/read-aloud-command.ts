import type { useAutoSaveSettings } from "@/hooks/use-auto-save-settings";
import type { ReaderActionInput } from "@/pages/reader/commands";
import { IS_READ_ALOUD_SUPPORTED } from "@/services/tts";
import type { Playback } from "./use-playback";
import type { RsvpSlot } from "./use-rsvp";

type UpdateSetting = ReturnType<typeof useAutoSaveSettings>["updateSetting"];

export function toggleRsvpAudio({ isAudioOn, voice, handle }: RsvpSlot, update: UpdateSetting) {
	if (isAudioOn) voice.stop();
	else handle.current?.pause();
	update("rsvpAudio", !isAudioOn);
}

/** `l` and the palette's listen entries: in RSVP they turn RSVP audio on or off, as on the classic reader. */
export function readAloudCommand(
	{ voice, rsvp }: Pick<Playback, "voice" | "rsvp">,
	{ isReady, backToVoice }: { isReady: boolean; backToVoice: (() => void) | null },
	update: UpdateSetting,
): ReaderActionInput["readAloud"] {
	if (!IS_READ_ALOUD_SUPPORTED) return null;
	if (rsvp)
		return {
			title: rsvp.isAudioOn ? "Turn RSVP audio off" : "Turn RSVP audio on",
			isReady,
			toggle: () => toggleRsvpAudio(rsvp, update),
			backToVoice: null,
		};
	return {
		title: voice.status === "playing" ? "Pause listening" : "Listen",
		isReady,
		toggle: () => void voice.toggle(),
		backToVoice,
	};
}
