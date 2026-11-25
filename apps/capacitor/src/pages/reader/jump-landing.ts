/**
 * Whether a jump to a paragraph's first word lands on the paragraph's top
 * rather than the word's line: a chapter title, or the title image a chapter
 * opens on, renders above that word, and a word-scroll would push it out of
 * view. A figure before any other paragraph is the text's, not the jump's.
 */
export function landsOnParagraphTop(jump: {
	isParagraphStart: boolean;
	hasChapterHeading: boolean;
	opensChapter: boolean;
	hasLeadingFigures: boolean;
}): boolean {
	if (!jump.isParagraphStart) return false;
	return jump.hasChapterHeading || (jump.opensChapter && jump.hasLeadingFigures);
}
