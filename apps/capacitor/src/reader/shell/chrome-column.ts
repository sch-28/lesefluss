import type { useAppearanceSettings } from "@/hooks/use-appearance-settings";
import { RSVP_COLUMN_PX, readerColumnWidthPx } from "@/pages/reader/column-width";
import { isSpreadAt, pageGeometry } from "@/reader/layouts/page-geometry";

type Appearance = Pick<
	ReturnType<typeof useAppearanceSettings>,
	"fontSize" | "margin" | "paginationStyle"
>;

/**
 * The header's and progress bar's width: the text plus the reader margin each side, as
 * in scroll, so a spread's wider page margins do not push them past the text.
 */
export function chromeColumn(appearance: Appearance, readerWidth: number, isRsvp: boolean) {
	const { fontSize, margin, paginationStyle } = appearance;
	const isPage = paginationStyle === "page" && readerWidth > 0;
	const isSpread = isPage && isSpreadAt(Math.round(readerWidth));
	if (isRsvp) return { column: RSVP_COLUMN_PX, isSpread };
	if (isPage)
		return {
			column: pageGeometry(Math.round(readerWidth), margin).pageWidth + 2 * margin,
			isSpread,
		};
	return { column: readerColumnWidthPx(fontSize, margin), isSpread };
}
