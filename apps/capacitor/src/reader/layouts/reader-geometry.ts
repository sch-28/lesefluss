import type { PaginationStyle, ReaderColumns, ReaderTextWidth } from "@lesefluss/core";
import { readerColumnWidthPx } from "@/pages/reader/column-width";

/** Below this window width the reader keeps its phone layout, whatever Columns and Text width say. */
export const WIDE_MIN_PX = 600;

/** A column's longest line in em of the text size; Medium is about 65-70 characters. */
export const TEXT_WIDTH_EM: Record<ReaderTextWidth, number> = {
	narrow: 30,
	medium: 36,
	wide: 44,
	full: Number.POSITIVE_INFINITY,
};

/** Auto adds a column only while each stays this wide. */
const AUTO_MIN_COLUMN_EM = 26;
/** A fixed column count gives up a column below this, rather than squeeze lines unreadably short. */
const FIXED_MIN_COLUMN_EM = 20;
const MAX_COLUMNS = 3;
const MIN_GUTTER_EM = 4;
/** Several columns read as a book laid open: a narrow margin would squeeze its edges. */
const MULTI_COLUMN_MIN_MARGIN = 48;
const PHONE_PAGE_MAX_WIDTH = 700;

export type ReaderGeometryInput = {
	windowPx: number;
	fontPx: number;
	marginPx: number;
	columns: ReaderColumns;
	textWidth: ReaderTextWidth;
	layout: PaginationStyle;
};

export interface ReaderGeometry {
	columns: number;
	/** One column's text width, without margins. */
	columnWidth: number;
	/** Space between two columns; 0 for one. */
	gap: number;
	/** The text block's outer margin on each side. */
	margin: number;
	/** All columns and gaps, without the outer margins. */
	blockWidth: number;
}

function phoneGeometry({ windowPx, marginPx }: ReaderGeometryInput): ReaderGeometry {
	const columnWidth = Math.max(0, Math.min(windowPx, PHONE_PAGE_MAX_WIDTH) - 2 * marginPx);
	return { columns: 1, columnWidth, gap: 0, margin: marginPx, blockWidth: columnWidth };
}

/**
 * The text columns for a window: the page layout fits up to three, each no
 * wider than Text width allows; the scroll layout is always one column.
 * Below `WIDE_MIN_PX` this is the phone layout, unchanged by the settings.
 */
export function readerGeometry(input: ReaderGeometryInput): ReaderGeometry {
	const { windowPx, fontPx, marginPx, columns, textWidth, layout } = input;
	if (windowPx < WIDE_MIN_PX) return phoneGeometry(input);
	const cap = TEXT_WIDTH_EM[textWidth] * fontPx;
	const gutter = Math.max(2 * marginPx, MIN_GUTTER_EM * fontPx);
	const marginFor = (n: number) => (n > 1 ? Math.max(marginPx, MULTI_COLUMN_MIN_MARGIN) : marginPx);
	const fill = (n: number) => (windowPx - 2 * marginFor(n) - (n - 1) * gutter) / n;

	let n = 1;
	if (layout === "page") {
		if (columns === "auto") {
			n = MAX_COLUMNS;
			while (n > 1 && fill(n) < AUTO_MIN_COLUMN_EM * fontPx) n--;
		} else {
			n = Number(columns);
			while (n > 1 && fill(n) < FIXED_MIN_COLUMN_EM * fontPx) n--;
		}
	}
	const columnWidth = Math.max(0, Math.floor(Math.min(cap, fill(n))));
	const gap = n > 1 ? gutter : 0;
	return {
		columns: n,
		columnWidth,
		gap,
		margin: marginFor(n),
		blockWidth: n * columnWidth + (n - 1) * gap,
	};
}

/** The scroll layout's `--lf-column`, margins included; a phone keeps today's column. */
export function scrollColumnPx(
	windowPx: number,
	fontPx: number,
	marginPx: number,
	textWidth: ReaderTextWidth,
): number {
	if (windowPx < WIDE_MIN_PX) return readerColumnWidthPx(fontPx, marginPx);
	const input = { windowPx, fontPx, marginPx, textWidth, columns: "1", layout: "scroll" } as const;
	const { columnWidth, margin } = readerGeometry(input);
	return columnWidth + 2 * margin;
}
