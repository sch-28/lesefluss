import { useEffect } from "react";
import type { ReadingRulerSetting } from "@/hooks/use-appearance-settings";
import type { Decorations } from "../decorations/decorations";
import type { ReadingRuler } from "../overlays/reading-ruler";
import type { PositionController } from "../position/controller";

/** The spoken word drives the ruler as it drives the active highlight. */
export const withSpokenRuler = (decorations: Decorations, ruler: ReadingRuler): Decorations => ({
	...decorations,
	setActiveWord(word) {
		decorations.setActiveWord(word);
		ruler.setSpoken(word);
	},
});

/**
 * The ruler setting on the overlay's band, which follows the controller's
 * word. It only listens to the controller: it never navigates or saves.
 */
export function useReadingRuler(
	ruler: ReadingRuler | null,
	controller: PositionController | undefined,
	setting: ReadingRulerSetting | undefined,
	isTextShown: boolean,
) {
	const lines = setting?.isOn && isTextShown ? setting.lines : null;
	useEffect(() => {
		ruler?.setLines(lines);
	}, [ruler, lines]);
	useEffect(() => {
		if (!ruler || !controller) return;
		ruler.setReading(controller.word());
		return controller.subscribe((word) => ruler.setReading(word));
	}, [ruler, controller]);
}
