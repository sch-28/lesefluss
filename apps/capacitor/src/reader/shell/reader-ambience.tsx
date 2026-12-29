import { ambienceLayers } from "@lesefluss/core";
import { type ReactNode, useMemo, useState } from "react";
import { useRegisterCommands } from "@/commands/registry";
import { AmbienceSheet } from "@/components/ambience/ambience-sheet";
import { useStartStop } from "@/components/ambience/use-start-stop";
import { useStopWhenUnplugged } from "@/components/ambience/use-stop-when-unplugged";
import { PIANO_PIECES } from "@/services/ambience/pieces";
import { useSavedAmbience } from "@/services/ambience/use-ambience";
import { AmbienceContext } from "./ambience-context";

const KEYWORDS = [
	"background",
	"noise",
	"rain",
	"music",
	...(PIANO_PIECES.length ? ["piano"] : []),
];

/** The mixer and its palette commands, for every kind of book. */
export function ReaderAmbience({ children }: { children: ReactNode }) {
	const [isMixerOpen, setMixerOpen] = useState(false);
	const [hasHeaderButton, setHasHeaderButton] = useState(false);
	const { isRunning, mix } = useSavedAmbience();
	const { start, stop } = useStartStop();
	useStopWhenUnplugged();
	useRegisterCommands([
		{
			id: "reader.ambience",
			title: isRunning ? "Stop ambient sound" : "Start ambient sound",
			sheetTitle: "Ambient sound",
			keywords: KEYWORDS,
			scope: "reader",
			run() {
				if (ambienceLayers(mix).length === 0) return setMixerOpen(true);
				if (isRunning) stop();
				else start();
			},
		},
		{
			id: "reader.ambience-mixer",
			title: "Open ambient sound mixer",
			keywords: [...KEYWORDS, "mix", "volume"],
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
