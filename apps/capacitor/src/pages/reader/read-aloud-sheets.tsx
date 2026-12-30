import { DEFAULT_SETTINGS } from "@lesefluss/core";
import { useRouter } from "@tanstack/react-router";
import { useCallback, useMemo, useState } from "react";
import { ActionSheet } from "../../components/action-sheet";
import { VoiceSheet } from "../../components/read-aloud/voice-sheet";
import { useAutoSaveSettings } from "../../hooks/use-auto-save-settings";
import { queryHooks } from "../../services/db/hooks";
import type { ReadAloudSpeech } from "../../services/tts";
import { languageName, parseVoiceChoices, withVoice } from "../../services/tts/voices";
import type { SleepTimerChoice } from "./use-read-aloud";

const SLEEP_TIMER_MINUTES = [15, 30, 45, 60];

type Options = {
	setSleepTimer: (choice: SleepTimerChoice) => void;
	hasChapters: boolean;
	language: string | null;
	speech: ReadAloudSpeech;
};

/** The sleep timer and voice picker the listen controls open, in both readers. */
export function useReadAloudSheets({ setSleepTimer, hasChapters, language, speech }: Options) {
	const router = useRouter();
	const { updateSetting } = useAutoSaveSettings();
	const { data: settings } = queryHooks.useSettings();
	const ttsVoices = settings?.ttsVoices ?? DEFAULT_SETTINGS.TTS_VOICES;
	const [isSleepTimerOpen, setIsSleepTimerOpen] = useState(false);
	const [isVoiceSheetOpen, setIsVoiceSheetOpen] = useState(false);
	const sleepTimerItems = useMemo(
		() => [
			{ label: "Off", onSelect: () => setSleepTimer(null) },
			...SLEEP_TIMER_MINUTES.map((minutes) => ({
				label: `${minutes} minutes`,
				onSelect: () => setSleepTimer({ minutes }),
			})),
			...(hasChapters
				? [{ label: "End of chapter", onSelect: () => setSleepTimer("chapterEnd") }]
				: []),
		],
		[setSleepTimer, hasChapters],
	);
	const selectVoice = useCallback(
		(voice: string | null) => {
			updateSetting(
				"ttsVoices",
				JSON.stringify(withVoice(parseVoiceChoices(ttsVoices), language, voice)),
			);
			setIsVoiceSheetOpen(false);
		},
		[updateSetting, ttsVoices, language],
	);
	const openSleepTimer = useCallback(() => setIsSleepTimerOpen(true), []);
	const openVoice = useCallback(() => setIsVoiceSheetOpen(true), []);
	const sheets = (
		<>
			<ActionSheet
				open={isSleepTimerOpen}
				onOpenChange={setIsSleepTimerOpen}
				title="Stop listening after"
				items={sleepTimerItems}
			/>
			<VoiceSheet
				open={isVoiceSheetOpen}
				onOpenChange={setIsVoiceSheetOpen}
				language={language}
				languageLabel={languageName(language)}
				selected={speech.voice}
				speech={speech}
				onSelect={selectVoice}
				onOpenSettings={() => {
					setIsVoiceSheetOpen(false);
					void router.navigate({ href: "/tabs/settings/read-aloud" });
				}}
			/>
		</>
	);
	return { openSleepTimer, openVoice, sheets };
}
