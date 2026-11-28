/** A thumbnail is at least this wide: three across on a 390px phone. */
const MIN_CELL_PX = 96;
export const THUMB_GAP_PX = 12;
/** The page number under each thumbnail. */
const LABEL_PX = 24;
const MIN_COLUMNS = 2;
/** Rows drawn beyond the visible ones on each side, so a scroll meets drawn pages. */
const OVERSCAN_ROWS = 1;

export type ThumbnailLayout = {
	cols: number;
	/** The width of a cell and the height its page box takes. */
	cellPx: number;
	boxPx: number;
	rowPx: number;
	totalPx: number;
	pageCount: number;
};

/** Cells of one shape (the page's `aspect`, height over width) in as many columns as fit `widthPx`. */
export function thumbnailLayout(
	widthPx: number,
	pageCount: number,
	aspect: number,
): ThumbnailLayout {
	const cols = Math.max(
		MIN_COLUMNS,
		Math.floor((widthPx + THUMB_GAP_PX) / (MIN_CELL_PX + THUMB_GAP_PX)),
	);
	const cellPx = Math.max(1, (widthPx - (cols - 1) * THUMB_GAP_PX) / cols);
	const boxPx = cellPx * (Number.isFinite(aspect) && aspect > 0 ? aspect : Math.SQRT2);
	const rowPx = boxPx + LABEL_PX + THUMB_GAP_PX;
	const rows = Math.ceil(pageCount / cols);
	return { cols, cellPx, boxPx, rowPx, totalPx: rows * rowPx, pageCount };
}

/** The pages in the rows on screen, and those in the rows just past them. */
export function pagesInView(layout: ThumbnailLayout, scrollTop: number, viewPx: number) {
	const { cols, rowPx, pageCount } = layout;
	const rows = Math.ceil(pageCount / cols);
	const first = Math.min(rows - 1, Math.max(0, Math.floor(scrollTop / rowPx)));
	const last = Math.min(rows - 1, Math.floor((scrollTop + Math.max(0, viewPx)) / rowPx));
	const pagesOf = (from: number, to: number) => {
		const pages: number[] = [];
		for (let i = from * cols; i < Math.min(pageCount, (to + 1) * cols); i++) pages.push(i);
		return pages;
	};
	const visible = pagesOf(first, last);
	const around = [
		...pagesOf(Math.max(0, first - OVERSCAN_ROWS), first - 1),
		...pagesOf(last + 1, Math.min(rows - 1, last + OVERSCAN_ROWS)),
	];
	return { visible, around };
}

/** The scroll that centres `page`'s row in a view `viewPx` tall. */
export function scrollTopFor(layout: ThumbnailLayout, page: number, viewPx: number): number {
	const top = Math.floor(page / layout.cols) * layout.rowPx;
	const max = Math.max(0, layout.totalPx - viewPx);
	return Math.min(max, Math.max(0, top - (viewPx - layout.rowPx) / 2));
}
