import { useContext, useLayoutEffect } from "react";
import { statusLine } from "@/components/ambience/mixer-status";
import {
	useAmbienceState,
	useHeardLayers,
	useSavedAmbience,
} from "@/services/ambience/use-ambience";
import { AmbienceContext } from "./ambience-context";

/** Opens the mixer. Its name says whether a mix is heard, or why a started one is not; null outside a reader. */
export function useAmbienceAction() {
	const context = useContext(AmbienceContext);
	const isHeard = useHeardLayers().length > 0;
	const playback = { ...useSavedAmbience(), ...useAmbienceState() };
	if (!context) return null;
	const silence = playback.isRunning ? `. ${statusLine(playback).text}` : "";
	return {
		label: `Ambient sound${isHeard ? ", on" : silence}`,
		menuLabel: "Ambient sound",
		isActive: isHeard,
		onSelect: context.openMixer,
		disabled: false,
	};
}

/** The reader's header says whether its row has room for the ambience button. */
export function useAmbienceButtonRoom(hasRoom: boolean) {
	const setHasRoom = useContext(AmbienceContext)?.setHasHeaderButton;
	useLayoutEffect(() => {
		setHasRoom?.(hasRoom);
		return () => setHasRoom?.(false);
	}, [setHasRoom, hasRoom]);
}
