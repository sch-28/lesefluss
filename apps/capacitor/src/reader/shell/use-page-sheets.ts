import { useContext } from "react";
import { AmbienceContext } from "./ambience-context";
import { CLOSED, useSheets } from "./use-sheets";

export type PageSheets = ReturnType<typeof usePageSheets>;

/** A page view's sheets. `isFree`: the pages are open, and neither a sheet nor the ambient mixer lies over them. */
export function usePageSheets(isOpen: boolean, hasChapters: boolean) {
	const sheets = useSheets(hasChapters);
	const isMixerOpen = !!useContext(AmbienceContext)?.isMixerOpen;
	return {
		...sheets,
		close: () => sheets.setSheets(CLOSED),
		isFree: isOpen && !sheets.isAnyOpen && !isMixerOpen,
	};
}
