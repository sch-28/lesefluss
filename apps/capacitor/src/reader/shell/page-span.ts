import { POSITIONS_PER_PAGE } from "../pages/page-source";

export type PageSpan = { from: number; to: number };

/** The positions of one page, the range a page bookmark is found in. */
export function pageSpan(page: number): PageSpan {
	const from = page * POSITIONS_PER_PAGE;
	return { from, to: from + POSITIONS_PER_PAGE - 1 };
}
