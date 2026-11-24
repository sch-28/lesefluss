import { useMemo } from "react";
import { useAutoSaveSettings } from "@/hooks/use-auto-save-settings";
import { useReadAloudSheets } from "@/pages/reader/read-aloud-sheets";
import type { RsvpAudio } from "@/pages/reader/rsvp-view";
import { IS_READ_ALOUD_SUPPORTED } from "@/services/tts";
import type { RsvpSlot } from "./use-rsvp";

/** The classic RSVP's listen controls: its toggle, play, speed, voice and sleep timer drive the voice. */
export function useRsvpAudio(rsvp: RsvpSlot, language: string | null) {
	const { voice, isAudioOn, handle } = rsvp;
	const { speech, sleepTimer } = voice;
	const { updateSetting } = useAutoSaveSettings();
	const sheets = useReadAloudSheets({
		setSleepTimer: voice.setSleepTimer,
		hasChapters: rsvp.hasChapters,
		language,
		speech,
	});
	const { openVoice, openSleepTimer } = sheets;
	const audio = useMemo<RsvpAudio | null>(
		() =>
			IS_READ_ALOUD_SUPPORTED
				? {
						isOn: isAudioOn,
						isPlaying: voice.status === "playing",
						onToggleAudio() {
							if (isAudioOn) voice.stop();
							else handle.current?.pause();
							updateSetting("rsvpAudio", !isAudioOn);
						},
						onTogglePlay: () => void voice.toggle(),
						wpm: speech.wpm,
						onWpmChange: (wpm) => updateSetting("ttsWpm", wpm),
						isSleepTimerOn: sleepTimer.endsAt !== null || sleepTimer.isAtChapterEnd,
						onOpenVoice: openVoice,
						onOpenSleepTimer: openSleepTimer,
					}
				: null,
		[voice, isAudioOn, handle, speech, sleepTimer, updateSetting, openVoice, openSleepTimer],
	);
	return { audio, sheets: sheets.sheets };
}
