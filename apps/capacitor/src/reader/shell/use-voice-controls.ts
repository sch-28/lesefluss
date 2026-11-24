import { type RefObject, useCallback } from "react";
import type { useReadAloud } from "@/pages/reader/use-read-aloud";
import type { VoiceBridge } from "./playback-bridges";

type Speech = Pick<ReturnType<typeof useReadAloud>, "toggle" | "stop" | "skip">;

/** The voice's commands, each handing the position over first: the speech itself changes later. */
export function useVoiceControls(bridgeRef: RefObject<VoiceBridge | null>, speech: Speech) {
	const { toggle, stop: stopSpeech, skip: skipSpeech } = speech;
	const stop = useCallback(() => {
		bridgeRef.current?.stop();
		stopSpeech();
	}, [bridgeRef, stopSpeech]);
	// A jump right after must not move a voice whose pause has not landed yet.
	const pause = useCallback(() => {
		bridgeRef.current?.pausing();
		void toggle();
	}, [bridgeRef, toggle]);
	const skip = (direction: 1 | -1) => {
		bridgeRef.current?.skipping();
		skipSpeech(direction);
	};
	const isOn = useCallback(() => bridgeRef.current?.isOn() ?? false, [bridgeRef]);
	return { toggle, stop, pause, skip, isOn };
}
