import { useAutoSaveSettings } from "@/hooks/use-auto-save-settings";
import { ReadAloudControls } from "@/pages/reader/read-aloud-controls";
import { useReadAloudSheets } from "@/pages/reader/read-aloud-sheets";
import type { PositionController } from "../position/controller";
import { readFromHere } from "./playback-bridges";
import type { Voice } from "./use-voice";

type Props = {
	voice: Voice;
	language: string | null;
	hasChapters: boolean;
	controller: PositionController | undefined;
	/** The view left the voice: the controls carry the browse bar's Back and Read from here. */
	browsing: boolean;
};

/** The classic reader's listen controls without its close (the header's Listen closes), docked above the progress bar and search toolbar so they cover neither. */
export function PlaybackControls({ voice, language, hasChapters, controller, browsing }: Props) {
	const { updateSetting } = useAutoSaveSettings();
	const { setSleepTimer, speech } = voice;
	const sheets = useReadAloudSheets({ setSleepTimer, hasChapters, language, speech });
	if (voice.status === "off") return sheets.sheets;
	return (
		<>
			<div className="absolute inset-x-0 bottom-full h-0">
				<ReadAloudControls
					className="read-aloud-controls--docked"
					status={voice.status}
					wpm={speech.wpm}
					measuredWpm={voice.measuredWpm}
					sleepTimer={voice.sleepTimer}
					isFollowing={!browsing}
					onTogglePlay={() => void voice.toggle()}
					onSkip={voice.skip}
					onWpmChange={(wpm) => updateSetting("ttsWpm", wpm)}
					onOpenSleepTimer={sheets.openSleepTimer}
					onOpenVoice={sheets.openVoice}
					onBackToVoice={() => controller?.back()}
					onReadFromView={() => readFromHere(controller, voice)}
				/>
			</div>
			{sheets.sheets}
		</>
	);
}
