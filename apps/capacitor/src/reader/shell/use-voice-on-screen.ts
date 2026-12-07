import { useLayoutEffect, useState } from "react";
import { useAutoSaveSettings } from "@/hooks/use-auto-save-settings";
import type { ReaderApi } from "@/pages/reader/reader-api/types";
import type { PositionController } from "../position/controller";

export type { ReaderApi };

const POLL_MS = 300;

/**
 * Whether the view browses with the voice's word on screen and Follow off: Follow off leaves the
 * view browsing while it reads, and with the spoken word in view there is nothing to go back to.
 * Polled, as a page turn moves no position.
 */
export function useIsAtVoice(
	api: ReaderApi | null,
	controller: PositionController | undefined,
	isBrowsingVoice: boolean,
): boolean {
	const isFollowOff = useAutoSaveSettings().settings?.ttsFollow === false;
	const isOn = isBrowsingVoice && isFollowOff;
	const [isOnScreen, setOnScreen] = useState(false);
	// Layout effect: the first read lands before paint, so a Follow-off listen never flashes Back to voice.
	useLayoutEffect(() => {
		if (!isOn || !api || !controller) {
			setOnScreen(false);
			return;
		}
		const read = () => {
			const voiceWord = controller.browseAnchor()?.word;
			const span = api.visibleWords();
			setOnScreen(
				voiceWord !== undefined && !!span && voiceWord >= span.first && voiceWord <= span.last,
			);
		};
		read();
		const timer = setInterval(read, POLL_MS);
		return () => clearInterval(timer);
	}, [api, controller, isOn]);
	return isOn && isOnScreen;
}
