import { ambienceLayers, DEFAULT_SETTINGS, parseAmbienceMix } from "@lesefluss/core";
import { useEffect, useLayoutEffect, useMemo, useSyncExternalStore } from "react";
import { useIsForeground } from "@/hooks/use-is-foreground";
import { queryHooks } from "@/services/db/hooks";
import { ambience } from "./ambience";
import type { AmbienceState } from "./controller";
import { type AmbienceBlock, audibleLayers, type LayerTarget } from "./plan";

export function useSavedAmbience() {
	const { data: settings } = queryHooks.useSettings();
	const { isStarted, isPreview, kept } = useAmbienceState();
	const stored = settings?.ambienceMix;
	const storedMix = useMemo(() => parseAmbienceMix(stored), [stored]);
	const keptMix = kept?.incoming === stored ? kept?.mix : undefined;
	const mix = keptMix ?? storedMix;
	const isOn = keptMix !== undefined || (settings?.ambienceOn ?? DEFAULT_SETTINGS.AMBIENCE_ON);
	const isAutoStart = settings?.ambienceAutoStart ?? DEFAULT_SETTINGS.AMBIENCE_AUTO_START;
	const hasSounds = ambienceLayers(mix).length > 0;
	/** Started, with something to play; read-aloud or a closed book may still keep it silent. */
	const isRunning = isOn && hasSounds && (isStarted || (isAutoStart && !isPreview));
	/** Silent here, and the next book starts it. */
	const startsWithBook = isOn && hasSounds && isAutoStart && !isRunning;
	return { isOn, isRunning, isAutoStart, startsWithBook, mix };
}

/** Keeps ambience silent for `reason` while `isBlocked`. */
export function useAmbienceBlock(reason: AmbienceBlock, isBlocked: boolean) {
	useEffect(() => (isBlocked ? ambience.block(reason) : undefined), [reason, isBlocked]);
}

/** Plays the saved mix while the calling route is mounted. */
export function useAmbienceInReader() {
	useSavedMixPlayer(ambience.holdReader);
}

/** Lets the settings page be heard: a tap there starts the mix, closing the page ends it. */
export function useAmbiencePreview() {
	useSavedMixPlayer(ambience.holdPreview);
}

function useSavedMixPlayer(hold: () => () => void) {
	const { isOn, isAutoStart, mix } = useSavedAmbience();
	const isForeground = useIsForeground();
	useLayoutEffect(() => ambience.set({ isOn, isAutoStart, mix }), [isOn, isAutoStart, mix]);
	// Before the block, whose cleanup would else lift it under a reader still counted as open.
	// In the layout phase, so Settings never paints the state of an open book.
	useLayoutEffect(() => hold(), [hold]);
	useAmbienceBlock("background", !isForeground);
	useEffect(() => {
		window.addEventListener("online", ambience.retry);
		return () => window.removeEventListener("online", ambience.retry);
	}, []);
}

export function useAmbienceState(): AmbienceState {
	return useSyncExternalStore(ambience.subscribe, ambience.state);
}

/** The sounds heard now: none while something keeps the mix silent, and none that failed to load or are not on the device. */
export function useHeardLayers(): LayerTarget[] {
	const { isRunning, mix } = useSavedAmbience();
	const { statuses, isVoiceOn, isSessionPaused, isWaitingForTap } = useAmbienceState();
	if (!isRunning || isVoiceOn || isSessionPaused || isWaitingForTap || mix.master === 0) return [];
	return audibleLayers(mix).filter(({ id }) => {
		const status = statuses[id];
		return status !== "failed" && status !== "needs-connection" && status !== "not-downloaded";
	});
}
