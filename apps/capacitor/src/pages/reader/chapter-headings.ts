import { paragraphIndexForWord } from "@lesefluss/core";
import { getHeadingLevel } from "./paragraph";

/** The paragraphs a chapter starts exactly at the start of. */
export function chapterStartParagraphs(
	chapters: readonly { startWord: number }[],
	paragraphStartWords: readonly number[],
): Set<number> {
	const starts = new Set<number>();
	for (const ch of chapters) {
		const idx = paragraphIndexForWord(paragraphStartWords, ch.startWord);
		if (paragraphStartWords[idx] === ch.startWord) starts.add(idx);
	}
	return starts;
}

/**
 * Map paragraph index → chapter title to render as an inline header above that
 * paragraph.
 *
 * The reader renders chapter headers from `# `-prefixed lines in `content`.
 * Older imports (and EPUBs whose chapter titles were images rather than
 * `<h1>`-`<h6>` tags) have no such line at the chapter start, so a TOC jump
 * shows no header. The TOC label is still stored per chapter, so we fall back
 * to rendering it inline without re-importing the book.
 *
 * A title is emitted only when the chapter starts exactly at a paragraph
 * boundary and that paragraph has no heading of its own. The second guard keeps
 * headers from doubling up on books that already have one (real heading tags or
 * the importer-injected `# ` line), or, for a book with markup, only its `markupHeadings`.
 */
export function buildChapterHeadingMap(
	chapters: readonly { title: string; startWord: number }[],
	paragraphs: readonly string[],
	paragraphStartWords: readonly number[],
	markupHeadings: ReadonlyMap<number, number> | null = null,
): Map<number, string> {
	const map = new Map<number, string>();
	if (chapters.length === 0 || paragraphs.length === 0) return map;
	const isHeading = (idx: number) =>
		markupHeadings ? markupHeadings.has(idx) : getHeadingLevel(paragraphs[idx] ?? "") > 0;
	for (const ch of chapters) {
		const idx = paragraphIndexForWord(paragraphStartWords, ch.startWord);
		if (paragraphStartWords[idx] !== ch.startWord || isHeading(idx)) continue;
		// A start one word before a heading is that heading's, stored early by an
		// older import: the chapter has its title already.
		const isJustBeforeHeading =
			paragraphStartWords[idx + 1] === ch.startWord + 1 && isHeading(idx + 1);
		if (!isJustBeforeHeading) map.set(idx, ch.title);
	}
	return map;
}
