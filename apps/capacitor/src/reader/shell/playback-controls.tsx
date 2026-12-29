import { useAutoSaveSettings } from "@/hooks/use-auto-save-settings";
import { ReadAloudControls } from "@/pages/reader/read-aloud-controls";
import { useReadAloudSheets } from "@/pages/reader/read-aloud-sheets";
import type { PositionController } from "../position/controller";
import { readFromHere } from "./playback-bridges";
import type { Voice } from "./use-voice";
import { type ReaderApi, useIsAtVoice } from "./use-voice-on-screen";

export type PlaybackControlsProps = {
	voice: Voice;
	language: string | null;
	hasChapters: boolean;
	controller: PositionController | undefined;
	/** The view left the voice: the controls carry the browse bar's Back and Read from here. */
	browsing: boolean;
	api: ReaderApi | null;
};

/** The listen controls, docked above the progress bar and search toolbar so they cover neither. */
export function PlaybackControls(props: PlaybackControlsProps) {
	const { voice, controller, browsing, api } = props;
	const { updateSetting } = useAutoSaveSettings();
	const sheets = useReadAloudSheets({ ...props, ...voice });
	const isAtVoice = useIsAtVoice(api, controller, browsing && voice.status !== "off");
	if (voice.status === "off") return sheets.sheets;
	return (
		<>
			<div className="absolute inset-x-0 bottom-full h-0">
				<ReadAloudControls
					className="read-aloud-controls--docked"
					status={voice.status}
					wpm={voice.speech.wpm}
					measuredWpm={voice.measuredWpm}
					sleepTimer={voice.sleepTimer}
					isFollowing={!browsing || isAtVoice}
					onTogglePlay={() => void voice.toggle()}
					onSkip={voice.skip}
					onWpmChange={(wpm) => updateSetting("ttsWpm", wpm)}
					onOpenSleepTimer={sheets.openSleepTimer}
					onOpenVoice={sheets.openVoice}
					onStop={voice.stop}
					onBackToVoice={() => controller?.back()}
					onReadFromView={() => readFromHere(controller, voice)}
				/>
			</div>
			{sheets.sheets}
		</>
	);
}
