import { type MountedSection, sectionHolding } from "../layouts/layout";

/** Words `start` to `end`, both inclusive, as highlights store them. */
export type WordSelection = { start: number; end: number };

/**
 * The reader's own selection as the shell shows it. `id` changes only when a
 * new selection starts, `moving` while a finger or a handle still drags an end.
 */
export type ShownSelection = { id: number; words: WordSelection; moving: boolean };

export type SelectionEdge = "start" | "end";

export const sameWords = (a: WordSelection, b: WordSelection) =>
	a.start === b.start && a.end === b.end;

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
