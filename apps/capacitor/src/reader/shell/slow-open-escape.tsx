import { useLate } from "../pages/use-late";
import { ClassicReaderButton } from "./classic-reader-button";

/** After this long still opening, the way back to the classic reader shows over the skeleton. */
export const SLOW_OPEN_MS = 4000;

export function SlowOpenEscape() {
	return useLate(true, SLOW_OPEN_MS) ? (
		<div className="absolute inset-x-0 bottom-4 flex justify-center">
			<ClassicReaderButton />
		</div>
	) : null;
}
