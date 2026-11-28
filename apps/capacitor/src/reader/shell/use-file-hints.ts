import { useCallback, useMemo, useState } from "react";
import type { PageRenderer } from "../pages/page-renderer";
import type { PageSource } from "../pages/page-source";
import type { Direction } from "../pages/page-zoom";
import { outlineOfPages } from "./outline";

/**
 * What an open file tells about itself: its reading direction, and its own
 * contents, which replace the stored ones while the file is open.
 */
export function useFileHints(pages: PageSource | undefined) {
	const [hint, setHint] = useState<Direction | undefined>();
	const [fileOutline, setFileOutline] = useState<PageRenderer["outline"]>();
	const onHint = useCallback((next: Direction | undefined, outline: PageRenderer["outline"]) => {
		setHint(next);
		setFileOutline(outline);
	}, []);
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
	return { hint, onHint, outline };
}
