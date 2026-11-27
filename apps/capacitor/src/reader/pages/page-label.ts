export { pageLabel } from "@/services/page-books";

/** The bar's short spelling of the same page. */
export const pageShortLabel = (index: number, pageCount: number) => `${index + 1} / ${pageCount}`;

/** A spread's two pages, as the bar spells them. */
export const spreadShortLabel = (first: number, last: number, pageCount: number) =>
	`${first + 1}–${last + 1} / ${pageCount}`;

/** A spread's two pages, as a screen reader says them. */
export const spreadLabel = (first: number, last: number, pageCount: number) =>
	`Pages ${first + 1} and ${last + 1} of ${pageCount}`;
