import { DEFAULT_SETTINGS, parseAmbienceMix } from "@lesefluss/core";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useIsForeground } from "@/hooks/use-is-foreground";
import { queryHooks } from "@/services/db/hooks";
import { ambience } from "./ambience";
import type { AmbienceState } from "./controller";
import type { AmbienceBlock } from "./plan";

export function useSavedAmbience() {
	const { data: settings } = queryHooks.useSettings();
	const stored = settings?.ambienceMix;
	const mix = useMemo(() => parseAmbienceMix(stored), [stored]);
	return { isOn: settings?.ambienceOn ?? DEFAULT_SETTINGS.AMBIENCE_ON, mix };
}

/** Keeps ambience silent for `reason` while `isBlocked`. */
export function useAmbienceBlock(reason: AmbienceBlock, isBlocked: boolean) {
	useEffect(() => (isBlocked ? ambience.block(reason) : undefined), [reason, isBlocked]);
}

/** Plays the saved mix while the calling route is mounted. */
export function useAmbienceInReader() {
	const { isOn, mix } = useSavedAmbience();
	const isForeground = useIsForeground();
	useEffect(() => ambience.set({ isOn, mix }), [isOn, mix]);
	// Before the block, whose cleanup would else lift it under a reader still counted as open.
	useEffect(() => ambience.holdReader(), []);
	useAmbienceBlock("background", !isForeground);
	useEffect(() => {
		window.addEventListener("online", ambience.retry);
		return () => window.removeEventListener("online", ambience.retry);
	}, []);
}

export function useAmbienceState(): AmbienceState {
	return useSyncExternalStore(ambience.subscribe, ambience.state);
}
