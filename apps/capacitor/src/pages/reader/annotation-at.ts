import type { GlossaryEntry, Highlight } from "../../services/db/schema";
import type { GlossaryRange } from "./use-glossary-decorations";

/** The saved highlight covering `word`; stored ranges are inclusive. */
export const highlightAt = (rows: readonly Highlight[], word: number) =>
	rows.find((h) => word >= h.startWord && word <= h.endWord);

/** The words of the saved highlight covering `word`, as a selection takes them. */
export function highlightWordsAt(rows: readonly Highlight[], word: number) {
	const highlight = highlightAt(rows, word);
	return highlight ? { start: highlight.startWord, end: highlight.endWord } : null;
}

/** The glossary entry whose marked range covers `word`. */
export function glossaryEntryAt(
	ranges: ReadonlyMap<number, readonly GlossaryRange[]>,
	entries: readonly GlossaryEntry[],
	word: number,
): GlossaryEntry | undefined {
	for (const list of ranges.values()) {
		for (const r of list) {
			if (word >= r.startWord && word <= r.endWord) return entries.find((e) => e.id === r.entryId);
		}
	}
	return undefined;
}
