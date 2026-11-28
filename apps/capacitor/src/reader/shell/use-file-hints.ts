import { useCallback, useMemo, useState } from "react";
import type { PageRenderer } from "../pages/page-renderer";
import type { PageSource } from "../pages/page-source";
import { outlineOfPages } from "./outline";

/**
 * What the open file's pages tell about themselves: their reading direction, and
 * their own contents, which replace the stored ones while the file is open.
 */
export function useFileHints(pages: PageSource | undefined) {
	const [shown, setShown] = useState<PageRenderer | null>(null);
	// The hints outlive the pages for a moment, as a layout switch remounts them: no flip between.
	const [hinted, setHinted] = useState<PageRenderer | null>(null);
	const onPages = useCallback((next: PageRenderer | null) => {
		setShown(next);
		if (next) setHinted(next);
	}, []);
	const fileOutline = hinted?.outline;
	const outline = useMemo(
		() =>
			pages &&
			outlineOfPages({
				pageCount: pages.pageCount,
				outline: fileOutline?.some(({ page }) => page < pages.pageCount)
					? fileOutline.filter(({ page }) => page < pages.pageCount)
					: pages.outline,
			}),
		[pages, fileOutline],
	);
	return { shownPages: shown, hint: hinted?.direction, onPages, outline };
}
