import type { Direction } from "../pages/page-zoom";
import { type PageZoomStore, useZoomKeys } from "../pages/page-zoom-store";
import { usePageKeys } from "../pages/use-page-keys";
import type { PageNav } from "./layout-views/pages";

/** The keyboard's page turns and zoom, once the pages are open. */
export function usePageTurnKeys(
	view: Pick<PageNav, "step" | "turnTo"> | null,
	pageCount: number,
	direction: Direction,
	zoom: PageZoomStore | null,
	hasSpace = true,
) {
	useZoomKeys(zoom);
	usePageKeys(
		!!view,
		(move) => {
			if (!view) return;
			if ("by" in move) view.step(move.by);
			else view.turnTo(move.to === "first" ? 0 : pageCount - 1);
		},
		direction,
		hasSpace,
	);
}
