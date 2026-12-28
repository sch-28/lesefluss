import { IconButton } from "@lesefluss/ui/icon-button";
import { AudioWaveform } from "lucide-react";
import { useContext, useLayoutEffect } from "react";
import { useHeardLayers } from "@/services/ambience/use-ambience";
import { AmbienceContext } from "./ambience-context";

/** Opens the mixer from a header with room; the ⋯ menu has it at every width. */
export function AmbienceButton() {
	const context = useContext(AmbienceContext);
	const isHeard = useHeardLayers().length > 0;
	if (!context) return null;
	const label = isHeard ? "Ambient sound, on" : "Ambient sound";
	return (
		<IconButton
			aria-label={label}
			title={label}
			className={isHeard ? "text-primary" : undefined}
			onClick={context.openMixer}
		>
			<AudioWaveform />
		</IconButton>
	);
}

/** The reader's header says whether its row has room for the ambience button. */
export function useAmbienceButtonRoom(hasRoom: boolean) {
	const setHasRoom = useContext(AmbienceContext)?.setHasHeaderButton;
	useLayoutEffect(() => {
		setHasRoom?.(hasRoom);
		return () => setHasRoom?.(false);
	}, [setHasRoom, hasRoom]);
}
