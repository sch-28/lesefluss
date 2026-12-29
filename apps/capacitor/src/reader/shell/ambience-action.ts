import { ambienceLayers } from "@lesefluss/core";
import { useContext } from "react";
import { statusLine } from "@/components/ambience/mixer-status";
import { mixLabel } from "@/components/ambience/sounds";
import {
	useAmbienceState,
	useHeardLayers,
	useSavedAmbience,
} from "@/services/ambience/use-ambience";
import { AmbienceContext } from "./ambience-context";

/** Opens the mixer. A started mix is in its name, with why it is not heard; null outside a reader. */
export function useAmbienceAction() {
	const context = useContext(AmbienceContext);
	const heard = useHeardLayers();
	const playback = { ...useSavedAmbience(), ...useAmbienceState() };
	if (!context) return null;
	const { isRunning, mix } = playback;
	const isHeard = heard.length > 0;
	const silent = () => `: ${mixLabel(ambienceLayers(mix))}. ${statusLine(playback).text}`;
	const state = isHeard ? `, on: ${mixLabel(heard)}` : isRunning ? silent() : "";
	return {
		label: `Ambient sound${state}`,
		isActive: isHeard,
		isPinned: isRunning,
		onSelect: context.openMixer,
		disabled: false,
	};
}
