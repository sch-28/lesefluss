const NAMED_ENTITIES: Record<string, string> = {
	amp: "&",
	lt: "<",
	gt: ">",
	quot: '"',
	apos: "'",
	nbsp: " ",
	lsquo: "\u2018",
	rsquo: "\u2019",
	ldquo: "\u201c",
	rdquo: "\u201d",
	ndash: "\u2013",
	mdash: "\u2014",
	hellip: "\u2026",
};

function decodeEntity(match: string, dec?: string, hex?: string, name?: string): string {
	if (name) return NAMED_ENTITIES[name.toLowerCase()] ?? match;
	const code = dec ? Number(dec) : Number.parseInt(hex ?? "", 16);
	return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
}

/**
 * A blurb from a file as plain text, at most `max` characters: taggers fill it
 * from ComicVine as (often escaped) HTML, and descriptions show as plain text.
 * Paragraphs and line breaks stay; null when nothing is left.
 */
export function plainText(raw: string, max: number): string | null {
	const text = raw
		.replace(/<br\s*\/?>|<\/(?:p|div|li|h[1-6])\s*>/gi, "\n")
		.replace(/<\/?[a-z!][^<>]*>/gi, "")
		.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z]{2,6}));/gi, decodeEntity)
		.replace(/[^\S\n]+/g, " ")
		.replace(/ ?\n ?/g, "\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
	return text.slice(0, max).trim() || null;
}
