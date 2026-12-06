import { DEFAULT_SETTINGS, type ReaderColumns, type ReaderTextWidth } from "@lesefluss/core";
import { readerGeometry } from "./reader-geometry";

/** Words per chunk: one multicol layout pass stays fast on a slow phone. */
export const CHUNK_TARGET_WORDS = 2_000;

/** A tap's third of the page view: -1 back, 1 on, 0 the middle, which turns no page. */
export function tapZone(box: { left: number; width: number }, clientX: number): -1 | 0 | 1 {
	const x = (clientX - box.left) / box.width;
	return x < 1 / 3 ? -1 : x > 2 / 3 ? 1 : 0;
}

export interface PageGeometry {
	/** The page view's own width, its margins included. */
	width: number;
	/** The page view's horizontal padding: the reader margin, widened for several columns. */
	margin: number;
	columnsPerPage: number;
	columnWidth: number;
	/** The gutter between two columns; with one column, the margin between two pages. */
	columnGap: number;
	/** Distance between two column starts. */
	columnStride: number;
	/** Distance between two page starts; page indices and translateX step by it. */
	pageStride: number;
	/** The visible text box: a page's columns without the gap after them. */
	pageWidth: number;
}

export type PageColumns = { columns?: ReaderColumns; textWidth?: ReaderTextWidth };

/** Page layout for a reader `available` px wide; see `readerGeometry`. */
export function pageGeometry(
	available: number,
	margin: number,
	settings: PageColumns & { fontPx?: number } = {},
): PageGeometry {
	const g = readerGeometry({
		windowPx: available,
		fontPx: settings.fontPx ?? DEFAULT_SETTINGS.READER_FONT_SIZE,
		marginPx: margin,
		columns: settings.columns ?? DEFAULT_SETTINGS.READER_COLUMNS,
		textWidth: settings.textWidth ?? DEFAULT_SETTINGS.READER_TEXT_WIDTH,
		layout: "page",
	});
	// With no gutter the next page would start at the clip's edge, where a glyph's overhang shows (LESE-372).
	const columnGap = g.columns > 1 ? g.gap : g.margin;
	const columnStride = g.columnWidth + columnGap;
	return {
		width: g.blockWidth + 2 * g.margin,
		margin: g.margin,
		columnsPerPage: g.columns,
		columnWidth: g.columnWidth,
		columnGap,
		columnStride,
		pageStride: g.columns * columnStride,
		pageWidth: g.blockWidth,
	};
}

/**
 * Pages a chunk's measured scrollWidth maps to: ceil so a partial last column
 * counts, with 1px slack for scrollWidth's integer rounding at a fractional
 * stride, which would otherwise count a blank phantom page.
 */
export const pageCountOf = (chunkWidth: number, pageStride: number) =>
	Math.max(1, Math.ceil((chunkWidth - 1) / pageStride));

export type ChunkChild = {
	/** The child's first word; null for a bare text node, which never starts a chunk. */
	word: number | null;
	isHeading: boolean;
};

/**
 * Where a section's top-level children split into chunks of about
 * `target` words: the child index each chunk starts at. A cut never falls
 * right after a heading, so a heading never ends a chunk.
 */
export function chunkStarts(
	children: readonly ChunkChild[],
	target = CHUNK_TARGET_WORDS,
): number[] {
	const starts = [0];
	let chunkWord = children.find((c) => c.word !== null)?.word ?? 0;
	for (let i = 1; i < children.length; i++) {
		const { word } = children[i];
		if (word === null || word - chunkWord < target) continue;
		let cut = i;
		while (cut - 1 > starts[starts.length - 1] && headingBefore(children, cut)) cut--;
		if (headingBefore(children, cut)) continue;
		starts.push(cut);
		chunkWord = children[cut].word ?? word;
	}
	return starts;
}

/** Whether the last element child before `index` is a heading. */
function headingBefore(children: readonly ChunkChild[], index: number): boolean {
	for (let i = index - 1; i >= 0; i--) {
		if (children[i].word !== null) return children[i].isHeading;
	}
	return false;
}

/** `pageGeometry` for a page view, at the text size its typography gives it. */
export function measuredGeometry(view: HTMLElement, margin: number, columns: PageColumns = {}) {
	const fontPx = Number.parseFloat(getComputedStyle(view).fontSize) || undefined;
	const available = view.parentElement?.clientWidth ?? view.clientWidth;
	return pageGeometry(available, margin, { ...columns, fontPx });
}
