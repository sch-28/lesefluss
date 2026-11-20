/** One link of a book: an inclusive span of words and the web address it opens. */
export type LinkRange = { href: string; startWord: number; endWord: number };

const MAX_HREF_CHARS = 2000;

const isWordNumber = (value: unknown): value is number =>
	Number.isSafeInteger(value) && (value as number) >= 0;

// Readers open a link's href as it is, and copies hand an owner's links to
// other accounts, so only web links are kept, as the article importer keeps them.
function isLinkRange(value: unknown): value is LinkRange {
	if (typeof value !== "object" || value === null) return false;
	const { href, startWord, endWord } = value as Record<string, unknown>;
	return (
		typeof href === "string" &&
		href.length <= MAX_HREF_CHARS &&
		/^https?:\/\//i.test(href) &&
		isWordNumber(startWord) &&
		isWordNumber(endWord) &&
		startWord <= endWord
	);
}

/** The valid links of a stored or pushed `link_ranges` value; none for anything else. */
export function parseLinkRanges(json: string | null | undefined): LinkRange[] {
	if (json == null) return [];
	let ranges: unknown;
	try {
		ranges = JSON.parse(json);
	} catch {
		return [];
	}
	if (!Array.isArray(ranges)) return [];
	return ranges
		.filter(isLinkRange)
		.map(({ href, startWord, endWord }) => ({ href, startWord, endWord }));
}

export function serializeLinkRanges(ranges: readonly LinkRange[]): string | null {
	return ranges.length > 0 ? JSON.stringify(ranges) : null;
}

/** A pushed `link_ranges` value as it may be stored: its valid links, or null. */
export function storableLinkRanges(json: string | null | undefined): string | null {
	return serializeLinkRanges(parseLinkRanges(json));
}
