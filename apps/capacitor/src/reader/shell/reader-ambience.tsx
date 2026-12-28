import { ambienceLayers } from "@lesefluss/core";
import { type ReactNode, useMemo, useState } from "react";
import { useRegisterCommands } from "@/commands/registry";
import { AmbienceSheet } from "@/components/ambience/ambience-sheet";
import { useAutoSaveSettings } from "@/hooks/use-auto-save-settings";
import { useSavedAmbience } from "@/services/ambience/use-ambience";
import { AmbienceContext } from "./ambience-context";

/** The mixer and its palette commands, for every kind of book. */
export function ReaderAmbience({ children }: { children: ReactNode }) {
	const [isMixerOpen, setMixerOpen] = useState(false);
	const [hasHeaderButton, setHasHeaderButton] = useState(false);
	const { isOn, mix } = useSavedAmbience();
	const { updateSetting } = useAutoSaveSettings();
	useRegisterCommands([
		{
			id: "reader.ambience",
			title: isOn ? "Turn off ambient sound" : "Turn on ambient sound",
			sheetTitle: "Ambient sound",
			keywords: ["background", "noise", "rain", "music"],
			scope: "reader",
			run() {
				updateSetting("ambienceOn", !isOn);
				// With nothing in the mix, on alone would play nothing.
				if (!isOn && ambienceLayers(mix).length === 0) setMixerOpen(true);
			},
		},
		{
			id: "reader.ambience-mixer",
			title: "Open ambient sound mixer",
			keywords: ["background", "noise", "rain", "music", "mix", "volume"],
			scope: "reader",
			run: () => setMixerOpen(true),
		},
	]);
	const value = useMemo(
		() => ({
			isMixerOpen,
			openMixer: () => setMixerOpen(true),
			hasHeaderButton,
			setHasHeaderButton,
		}),
		[isMixerOpen, hasHeaderButton],
	);
	return (
		<AmbienceContext.Provider value={value}>
			{children}
			<AmbienceSheet isOpen={isMixerOpen} onClose={() => setMixerOpen(false)} />
		</AmbienceContext.Provider>
	);
}
