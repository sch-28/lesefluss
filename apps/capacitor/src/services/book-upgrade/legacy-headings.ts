import { type BookMarkup, type Heading, textOffset } from "@lesefluss/core";

const HEADING_LINE = /^(#{1,6}) /;

/**
 * The old importer's `# ` heading lines of a 2.x text as headings over the
 * line's words, as the legacy reader shows them: a paragraph (text between
 * blank lines) starting with `#` to `######` and a space.
 */
export function legacyHeadingLines(text: string): Heading[] {
	const headings: Heading[] = [];
	let start = 0;
	for (const piece of text.split("\n\n")) {
		const marker = HEADING_LINE.exec(piece);
		if (marker) {
			const shown = piece.slice(marker[0].length);
			const body = start + marker[0].length + shown.length - shown.trimStart().length;
			const bodyEnd = start + piece.trimEnd().length;
			if (bodyEnd > body)
				headings.push({
					start: textOffset(body),
					end: textOffset(bodyEnd),
					level: marker[1].length as Heading["level"],
				});
		}
		start += piece.length + 2;
	}
	return headings;
}

/**
 * Adds a heading for each `# ` line no projected heading touches: the old
 * importer wrote some (a TOC title over an image, a `<p class="title">`) that
 * the original's markup has no heading for, and without one the new reader
 * shows the line as text. The text itself is not touched.
 */
export function withLegacyHeadings(markup: BookMarkup, text: string): BookMarkup {
	const missing = legacyHeadingLines(text).filter(
		(line) => !markup.headings.some((h) => h.start < line.end && h.end > line.start),
	);
	if (missing.length === 0) return markup;
	return {
		...markup,
		headings: [...markup.headings, ...missing].sort((a, b) => a.start - b.start),
	};
}
