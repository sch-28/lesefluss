const LEADING_NUMBER = /^(#?)(\d+)(?:\.\d+)?(?:\s*[.:)\-–—_]\s*|\s+)(?=\S)/;

/**
 * An entry's title without the order number its file name led with ("001. Title",
 * "030 - Title", "#12 Title"). Only a number that reads as an order number goes:
 * one with a "#", a leading zero, or the entry's own position, so "2001: A Space
 * Odyssey" keeps its year. `badge` is the number the cover shows; without one the
 * title keeps its own. The stored title never changes.
 */
export function entryTitle(title: string, badge: number | null): string {
	if (badge === null) return title;
	const match = LEADING_NUMBER.exec(title);
	if (!match) return title;
	const [prefix, hash, digits] = match;
	const isOrderNumber =
		hash === "#" || (digits.length > 1 && digits.startsWith("0")) || Number(digits) === badge;
	return isOrderNumber ? title.slice(prefix.length) : title;
}
