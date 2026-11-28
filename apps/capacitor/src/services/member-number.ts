/**
 * A member's shown #N: its own number, or in a series the book's series number,
 * so a series reads in order before anyone numbered it. The library card's
 * series badge deliberately shows only the member's own number.
 */
export function memberNumber(
	own: number | null,
	isSeries: boolean,
	bookSeriesIndex: number | null,
): number | null {
	return own ?? (isSeries ? bookSeriesIndex : null);
}
