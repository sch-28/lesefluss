/**
 * Column geometry carried over from the legacy page view
 * (`pages/reader/page-view/chunks.ts`), which stays as it is until it is retired.
 */

/** Words per chunk: one multicol layout pass stays fast on a slow phone. */
export const CHUNK_TARGET_WORDS = 2_000;

/** From this reader width a page is a two-page spread. */
export const SPREAD_MIN_WIDTH = 900;
const SINGLE_PAGE_MAX_WIDTH = 700;
const SPREAD_MAX_WIDTH = 1400;
/** A spread is a book laid open: a narrow reader margin would squeeze its edges and spine. */
export const SPREAD_MIN_MARGIN = 48;
export const SPREAD_MIN_GUTTER = 64;

export const isSpreadAt = (available: number) => available >= SPREAD_MIN_WIDTH;

/** A tap's third of the page view: -1 back, 1 on, 0 the middle, which turns no page. */
export function tapZone(box: { left: number; width: number }, clientX: number): -1 | 0 | 1 {
	const x = (clientX - box.left) / box.width;
	return x < 1 / 3 ? -1 : x > 2 / 3 ? 1 : 0;
}

export interface PageGeometry {
	/** The page view's own width, its margins included. */
	width: number;
	/** The page view's horizontal padding: the reader margin, widened on a spread. */
	margin: number;
	columnsPerPage: 1 | 2;
	columnWidth: number;
	/** The spine of a spread. */
	columnGap: number;
	/** Distance between two column starts. */
	columnStride: number;
	/** Distance between two page starts; page indices and translateX step by it. */
	pageStride: number;
	/** The visible text box: one page or a spread without the gap after it. */
	pageWidth: number;
}

/** Page layout for a reader `available` px wide (before the view's max-width). */
export function pageGeometry(available: number, margin: number): PageGeometry {
	const isSpread = isSpreadAt(available);
	const columnsPerPage = isSpread ? 2 : 1;
	const width = Math.min(available, isSpread ? SPREAD_MAX_WIDTH : SINGLE_PAGE_MAX_WIDTH);
	const outerMargin = isSpread ? Math.max(margin, SPREAD_MIN_MARGIN) : margin;
	const columnGap = isSpread ? Math.max(2 * margin, SPREAD_MIN_GUTTER) : 0;
	const columnWidth = Math.max(0, (width - 2 * outerMargin - columnGap) / columnsPerPage);
	const columnStride = columnWidth + columnGap;
	return {
		width,
		margin: outerMargin,
		columnsPerPage,
		columnWidth,
		columnGap,
		columnStride,
		pageStride: columnsPerPage * columnStride,
		pageWidth: columnsPerPage * columnWidth + (columnsPerPage - 1) * columnGap,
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
