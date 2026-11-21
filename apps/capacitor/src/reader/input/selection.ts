import type { MountedSection } from "../layouts/layout";
import { wordAtCaret } from "./word-at-point";

/** Words `start` to `end`, both inclusive, as highlights store them. */
export type WordSelection = { start: number; end: number };

const sectionHolding = (sections: readonly MountedSection[], word: number) =>
	sections.find((s) => word >= s.textMap.section.startWord && word < s.textMap.section.endWord);

/** The canonical words a DOM selection covers, or null when it is collapsed or outside the book. */
export function selectedWords(
	selection: Selection,
	sections: readonly MountedSection[],
): WordSelection | null {
	if (selection.rangeCount === 0 || selection.isCollapsed) return null;
	const range = selection.getRangeAt(0);
	const start = wordAtCaret(sections, { node: range.startContainer, offset: range.startOffset });
	const end = wordAtCaret(sections, { node: range.endContainer, offset: range.endOffset });
	if (start === null || end === null) return null;
	// A selection ending at the start of a word covers only the word before it.
	const last = end > start && endsBeforeWord(sections, end, range) ? end - 1 : end;
	return { start, end: Math.max(start, last) };
}

function endsBeforeWord(sections: readonly MountedSection[], word: number, range: Range): boolean {
	const wordRange = sectionHolding(sections, word)?.textMap.wordRange(word);
	return !!wordRange && wordRange.compareBoundaryPoints(Range.END_TO_START, range) >= 0;
}

/** The Range over `words`, or null when either end is not mounted. */
export function rangeOfWords(
	sections: readonly MountedSection[],
	words: WordSelection,
): Range | null {
	const from = sectionHolding(sections, words.start)?.textMap.wordRange(words.start);
	const to = sectionHolding(sections, words.end)?.textMap.wordRange(words.end);
	if (!from || !to) return null;
	from.setEnd(to.endContainer, to.endOffset);
	return from;
}

/** Sets the selection to exactly `words`, unless it already is, so a snap never feeds back into itself. */
export function selectWords(
	selection: Selection,
	sections: readonly MountedSection[],
	words: WordSelection,
): boolean {
	const range = rangeOfWords(sections, words);
	if (!range) return false;
	const current = selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
	const same =
		current &&
		current.compareBoundaryPoints(Range.START_TO_START, range) === 0 &&
		current.compareBoundaryPoints(Range.END_TO_END, range) === 0;
	if (!same)
		selection.setBaseAndExtent(
			range.startContainer,
			range.startOffset,
			range.endContainer,
			range.endOffset,
		);
	return true;
}
