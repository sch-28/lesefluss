import { toast } from "../../components/toast";
import { IS_DESKTOP } from "../../utils/platform";
import { ttsEngine } from "./index";
import { useTtsVoices } from "./use-voices";

// Electron reads aloud with the system's speech voices, and a Linux desktop often
// has none: there the entries say so instead of starting a voice that never speaks.

export const READ_ALOUD_MISSING_NOTE = "Not available on this computer";
export const READ_ALOUD_MISSING_TOAST = "Read aloud is not available on this computer";

/** True only in the desktop app on a computer without speech voices. */
export async function isReadAloudMissing(): Promise<boolean> {
	if (!IS_DESKTOP) return false;
	try {
		return (await ttsEngine.getVoices()).voices.length === 0;
	} catch {
		return true;
	}
}

/** The same, from the voices query; false until the voices are known. */
export function useIsReadAloudMissing(): boolean {
	const { data } = useTtsVoices(IS_DESKTOP);
	return IS_DESKTOP && data !== undefined && data.length === 0;
}

/** Starts read aloud, or says it is not available on this computer. */
export function startReadAloudIfAvailable(start: () => void): void {
	if (!IS_DESKTOP) {
		start();
		return;
	}
	void isReadAloudMissing().then((isMissing) => {
		if (isMissing) toast.info(READ_ALOUD_MISSING_TOAST);
		else start();
	});
}
