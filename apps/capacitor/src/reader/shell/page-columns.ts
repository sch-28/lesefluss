import { useElementWidth } from "@/hooks/use-element-width";
import { readerColumnWidthPx } from "@/pages/reader/column-width";
import { WIDE_MIN_PX } from "@/reader/layouts/reader-geometry";

const DOCUMENT = { current: document.documentElement };

/** The page chrome's column: the text's, widened to a spread; the header's spans a wide window. */
export function usePageColumns(
	appearance: { fontSize: number; margin: number },
	spreadWidthPx: number | null,
) {
	const column = Math.max(
		readerColumnWidthPx(appearance.fontSize, appearance.margin),
		spreadWidthPx ?? 0,
	);
	// From WIDE_MIN_PX the header spans the window, as the text reader's does (chromeColumn).
	const windowWidth = useElementWidth(DOCUMENT);
	const isWindowWide = windowWidth >= WIDE_MIN_PX;
	return { column, isWindowWide, headerColumn: isWindowWide ? windowWidth : column };
}
