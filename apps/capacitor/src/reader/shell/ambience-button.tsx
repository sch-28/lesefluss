import { IconButton } from "@lesefluss/ui/icon-button";
import { AudioWaveform } from "lucide-react";
import { useContext, useLayoutEffect } from "react";
import { useSavedAmbience } from "@/services/ambience/use-ambience";
import { AmbienceContext } from "./ambience-context";

/** Opens the mixer from a header with room; the ⋯ menu has it at every width. */
export function AmbienceButton() {
	const context = useContext(AmbienceContext);
	const { isOn } = useSavedAmbience();
	const setShown = context?.setHasHeaderButton;
	useLayoutEffect(() => {
		setShown?.(true);
		return () => setShown?.(false);
	}, [setShown]);
	if (!context) return null;
	const label = isOn ? "Ambient sound, on" : "Ambient sound";
	return (
		<IconButton
			aria-label={label}
			title={label}
			className={isOn ? "text-primary" : undefined}
			onClick={context.openMixer}
		>
			<AudioWaveform />
		</IconButton>
	);
}
