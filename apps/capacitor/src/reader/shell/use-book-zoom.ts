import { useMemo } from "react";
import { createPageZoom } from "../pages/page-zoom-store";
import { pageZoomLevelOf, setPageZoomLevel } from "../pages/remembered-zoom";

/** The open book's page zoom, starting at the level it was last read at and remembering each new one. */
export function useBookZoom(bookId: string) {
	// biome-ignore lint/correctness/useExhaustiveDependencies: the store lives for the open book
	return useMemo(
		() => createPageZoom(pageZoomLevelOf(bookId), (level) => setPageZoomLevel(bookId, level)),
		[],
	);
}
