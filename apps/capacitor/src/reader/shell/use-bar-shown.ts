import { useEffect, useState } from "react";
import type { LayoutView } from "./use-layout-view";

/** Whether the progress bar is out of its resting line: taps and the user's moves in `view` set it. */
export function useBarShown(view: Pick<LayoutView, "onBarCue"> | null) {
	const [isShown, setShown] = useState(false);
	useEffect(
		() =>
			view?.onBarCue((cue) => setShown((shown) => (cue === "toggle" ? !shown : cue === "show"))),
		[view],
	);
	return [isShown, setShown] as const;
}
