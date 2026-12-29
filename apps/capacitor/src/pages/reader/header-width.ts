/** A 44px icon and the gap after it, in the header's packed row (see page-header.tsx). */
const PITCH_REM = 2.875;
/** The row's padding, Back, ⋯ and the gaps around the middle. */
const FRAME_REM = 6.25;
/** Room for a title of a few words, with its own padding. */
const TITLE_REM = 7 + 0.5;

type HeaderRow = {
	/** 0 until measured. */
	widthPx: number;
	remPx: number;
	/** How many actions the list has, without a pinned one. */
	count: number;
	/** The first actions of the list, which stay while the row can hold them; the title gives way first. */
	essential: number;
	/** A serial's previous and next chapter. */
	hasArrows: boolean;
	/** More icons the row holds beside the list's, as Leave fullscreen. */
	extraIcons: number;
	/** An action that stays at any width: ambient sound while it is on. */
	hasPinned?: boolean;
};

export type HeaderFold = {
	/** The header shows this many of the list's first actions; ⋯ has the rest. */
	shown: number;
	/** Too little room for a title: only screen readers get it. */
	isTitleHidden: boolean;
	hasArrows: boolean;
	hasExtras: boolean;
};

/** What the header row holds: icons beside a title, else the essential ones without it. The chapter
 *  arrows and the extras go before those, and the first action always stays: its panel opens from its icon. */
export function readerHeaderFold(row: HeaderRow): HeaderFold {
	const { count, essential, hasArrows } = row;
	if (row.widthPx <= 0) return { shown: count, isTitleHidden: false, hasArrows, hasExtras: true };
	const pinnedRem = row.hasPinned ? PITCH_REM : 0;
	const rowRem = row.widthPx / row.remPx - FRAME_REM - pinnedRem;
	const besideExtrasRem = rowRem - row.extraIcons * PITCH_REM;
	const hasExtras = besideExtrasRem >= essential * PITCH_REM;
	const freeRem = hasExtras ? besideExtrasRem : rowRem;
	const arrowsRem = hasArrows ? 2 * PITCH_REM : 0;
	const iconsIn = (rem: number) => Math.max(0, Math.floor(rem / PITCH_REM));
	const besideTitle = iconsIn(freeRem - arrowsRem - TITLE_REM);
	if (besideTitle >= essential)
		return {
			shown: Math.min(count, besideTitle),
			isTitleHidden: false,
			hasArrows,
			hasExtras: true,
		};
	const fitsArrows = iconsIn(freeRem - arrowsRem) >= essential;
	return {
		shown: Math.min(essential, Math.max(1, iconsIn(freeRem))),
		isTitleHidden: true,
		hasArrows: hasArrows && fitsArrows,
		hasExtras,
	};
}

/** The icon row is capped to the text column, so the fold measures the row, not the full-width bar. */
export function headerRowWidthPx(headerPx: number, columnPx: number | null): number {
	return columnPx === null ? headerPx : Math.min(headerPx, columnPx);
}
