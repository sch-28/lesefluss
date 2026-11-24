import { type BookMarkup, parseBookMarkup } from "@lesefluss/core";

const HEADING_MARKER = /^#{1,6} \s*/;

/**
 * Paragraph index → heading level for a book in the book format, whose
 * headings live out of band in its markup instead of as `# ` lines in the text.
 * A paragraph is a heading when a markup heading covers all of its text; a
 * heading over part of a paragraph leaves it a plain paragraph. An old
 * importer's `# ` marker before a heading the styling upgrade placed on its
 * text counts as part of the heading. Null for a book without readable markup,
 * which keeps its in-band headings; with markup, a paragraph starting with a
 * literal `# ` (a code comment) and no heading over it stays text.
 */
export function markupHeadingLevels(
	markupJson: string | null | undefined,
	content: string | null,
	paragraphs: readonly string[],
): Map<number, number> | null {
	if (!markupJson || content === null || paragraphs.length === 0) return null;
	const markup: BookMarkup | null = parseBookMarkup(markupJson, content);
	if (!markup) return null;
	const levels = new Map<number, number>();

	const starts: number[] = new Array(paragraphs.length);
	let at = 0;
	for (let i = 0; i < paragraphs.length; i++) {
		starts[i] = at;
		at += paragraphs[i].length + 2;
	}

	for (const heading of markup.headings) {
		for (
			let i = paragraphAt(starts, heading.start);
			i < paragraphs.length && starts[i] < heading.end;
			i++
		) {
			const text = paragraphs[i];
			const textEnd = text.trimEnd().length;
			if (textEnd === 0) continue;
			const lead = text.length - text.trimStart().length;
			const textStart = lead + (HEADING_MARKER.exec(text.slice(lead))?.[0].length ?? 0);
			if (starts[i] + textStart >= heading.start && starts[i] + textEnd <= heading.end) {
				levels.set(i, heading.level);
			}
		}
	}
	return levels;
}

/** The last paragraph starting at or before `offset`. */
function paragraphAt(starts: readonly number[], offset: number): number {
	let lo = 0;
	let hi = starts.length - 1;
	while (lo < hi) {
		const mid = (lo + hi + 1) >> 1;
		if (starts[mid] <= offset) lo = mid;
		else hi = mid - 1;
	}
	return lo;
}

/** The `headingLevel` prop of paragraph `i`: 0 in a book with markup turns off in-band `# ` detection. */
export function markupHeadingLevelOf(
	levels: ReadonlyMap<number, number> | null | undefined,
	i: number,
): number | undefined {
	return levels ? (levels.get(i) ?? 0) : undefined;
}
