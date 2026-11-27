import type { PageSize } from "../page-renderer";
import type { Direction } from "../page-zoom";

/** Where an EPUB's spine item asks to sit in a spread (`rendition:page-spread-*`). */
export type SpreadHint = "left" | "right" | "center";

/** One spread: one page, or two in reading order (the lower index first). */
export type Spread = readonly [number] | readonly [number, number];

/** A page this much wider than tall is a spread already, and stands alone. */
export const WIDE_ASPECT = 1.2;
/** The window width double page starts at. */
export const SPREAD_MIN_WIDTH = 900;
/** Each page of a spread gets at least this much width at Fit page. */
export const SPREAD_MIN_PAGE_WIDTH = 360;
/** A page's aspect before it is measured: a typical comic page. */
export const PORTRAIT_ASPECT = 2 / 3;

export const isWideSize = (size: PageSize) => size.width > size.height * WIDE_ASPECT;

export type SpreadInput = {
	pageCount: number;
	/** The page standing alone with `coverAlone`; the first page unless the file names another. */
	coverIndex?: number | null;
	coverAlone: boolean;
	/** Shifts the pairing by one page: the first page after the cover stands alone. */
	offset: boolean;
	direction: Direction;
	isWide: (page: number) => boolean;
	hints?: readonly (SpreadHint | null | undefined)[];
};

/**
 * Pairs a book's pages into spreads. A cover set to stand alone, a wide page and
 * a page an EPUB centres stand alone, and the next page starts a new pair. An
 * EPUB's left and right hints put a page on its side: a page that cannot be
 * there starts a new pair or stands alone.
 */
export function planSpreads(input: SpreadInput): Spread[] {
	const { pageCount, coverAlone, offset, direction, isWide, hints = [] } = input;
	const cover = coverAlone ? (input.coverIndex ?? 0) : -1;
	const first: SpreadHint = direction === "rtl" ? "right" : "left";
	const second: SpreadHint = direction === "rtl" ? "left" : "right";
	const isAlone = (page: number) => page === cover || isWide(page) || hints[page] === "center";
	const spreads: Spread[] = [];
	let shift = offset && cover < 0;
	for (let page = 0; page < pageCount; page++) {
		if (isAlone(page)) {
			spreads.push([page]);
			if (page === cover) shift = offset;
			continue;
		}
		const next = page + 1;
		const pairs =
			!shift &&
			next < pageCount &&
			!isAlone(next) &&
			hints[page] !== second &&
			hints[next] !== first;
		shift = false;
		if (pairs) {
			spreads.push([page, next]);
			page = next;
		} else spreads.push([page]);
	}
	return spreads;
}

export type SpreadPlan = {
	readonly spreads: readonly Spread[];
	/** The spread `page` is on. */
	spreadOf(page: number): Spread;
	/**
	 * The one page a spread stores as the position: its first in reading order,
	 * and on the book's last spread its last, so reaching that spread finishes the
	 * book under the last-page rule.
	 */
	storedPage(spread: Spread): number;
	/**
	 * The page stored on the spread `by` away from `page`'s, or `page` at either end.
	 * Forward on the last spread from a page that is not its stored one (a jump
	 * landed there) goes to its last page, so the book can still be finished.
	 */
	step(page: number, by: 1 | -1): number;
};

export function spreadPlan(spreads: readonly Spread[]): SpreadPlan {
	const indexOf: number[] = [];
	spreads.forEach((spread, index) => {
		for (const page of spread) indexOf[page] = index;
	});
	const last = spreads.length - 1;
	const storedAt = (index: number) => {
		const spread = spreads[index];
		return index === last ? spread[spread.length - 1] : spread[0];
	};
	const spreadIndex = (page: number) => indexOf[page] ?? Math.max(0, Math.min(last, page));
	return {
		spreads,
		spreadOf: (page) => spreads[spreadIndex(page)] ?? [page],
		storedPage: (spread) => storedAt(spreadIndex(spread[0])),
		step(page, by) {
			const to = spreadIndex(page) + by;
			if (to === last + 1) return storedAt(last);
			return to < 0 || to > last ? page : storedAt(to);
		},
	};
}

/**
 * Whether two pages fit side by side: the window is wide enough and each page
 * of `aspect` (width over height) gets its minimum width at Fit page in `box`.
 */
export function hasRoomForTwo(windowWidth: number, box: PageSize, aspect: number): boolean {
	if (windowWidth < SPREAD_MIN_WIDTH) return false;
	const pageWidth = Math.min(box.width / 2, box.height * aspect);
	return pageWidth >= SPREAD_MIN_PAGE_WIDTH;
}

/**
 * A spread's pages scaled to one height and laid side by side, left to right
 * on screen: its size at scale 1 and where each page sits in it.
 */
export function spreadSize(sizes: readonly PageSize[]): {
	size: PageSize;
	parts: { x: number; width: number; height: number }[];
} {
	const height = Math.max(...sizes.map((size) => size.height));
	let x = 0;
	const parts = sizes.map((size) => {
		const width = (size.width * height) / size.height;
		const part = { x, width, height };
		x += width;
		return part;
	});
	return { size: { width: x, height }, parts };
}
