import { useAutoSaveSettings } from "@/hooks/use-auto-save-settings";
import { ambience } from "@/services/ambience/ambience";

/** Starts and stops the stored mix by a tap: the setting, and this sitting's sound with it. */
export function useStartStop() {
	const { updateSetting } = useAutoSaveSettings();
	return {
		start() {
			updateSetting("ambienceOn", true);
			ambience.start();
		},
		stop() {
			updateSetting("ambienceOn", false);
			ambience.stop();
		},
	};
}
