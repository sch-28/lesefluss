import { useCallback, useEffect, useState } from "react";
import type { LayoutView } from "./use-layout-view";

/**
 * Whether the progress bar is out of its resting line: taps and the user's moves in `view` set it.
 * The bar's own show goes out as a cue too, so the fullscreen header keeps in step with it.
 */
export function useBarShown(view: Pick<LayoutView, "onBarCue" | "cue"> | null) {
	const [isShown, setShown] = useState(false);
	useEffect(
		() =>
			view?.onBarCue((cue) => setShown((shown) => (cue === "toggle" ? !shown : cue === "show"))),
		[view],
	);
	const show = useCallback(() => (view ? view.cue("show") : setShown(true)), [view]);
	return [isShown, show] as const;
}
