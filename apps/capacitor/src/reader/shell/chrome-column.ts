import type { useAppearanceSettings } from "@/hooks/use-appearance-settings";
import { RSVP_COLUMN_PX } from "@/pages/reader/column-width";
import { pageGeometry } from "@/reader/layouts/page-geometry";
import { scrollColumnPx, WIDE_MIN_PX } from "@/reader/layouts/reader-geometry";

type Appearance = Pick<
	ReturnType<typeof useAppearanceSettings>,
	"fontSize" | "margin" | "paginationStyle" | "columns" | "textWidth"
>;

/**
 * `column` is the header's and bars' width: from `WIDE_MIN_PX` they span the
 * window, below it the text plus the reader margin each side. `textColumn` is
 * the text's own width, which the loading skeleton takes.
 */
export function chromeColumn(appearance: Appearance, readerWidth: number, isRsvp: boolean) {
	const { fontSize, margin, paginationStyle, textWidth } = appearance;
	const width = Math.round(readerWidth);
	const isPage = paginationStyle === "page" && width > 0;
	const page = isPage ? pageGeometry(width, margin, { ...appearance, fontPx: fontSize }) : null;
	const isMultiColumn = !isRsvp && (page?.columnsPerPage ?? 1) > 1;
	const textColumn = isRsvp
		? RSVP_COLUMN_PX
		: page
			? page.pageWidth + 2 * margin
			: scrollColumnPx(width, fontSize, margin, textWidth);
	const isWide = width >= WIDE_MIN_PX;
	return { column: isWide ? width : textColumn, textColumn, isMultiColumn, isWide };
}
