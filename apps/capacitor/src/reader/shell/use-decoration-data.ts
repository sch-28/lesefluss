import type { WordIndex } from "@lesefluss/core";
import { useEffect, useMemo } from "react";
import { buildParagraphIndex } from "@/pages/reader/paragraph-index";
import { useGlossaryDecorations } from "@/pages/reader/use-glossary-decorations";
import { queryHooks } from "@/services/db/hooks";
import { type Decorations, HIGHLIGHT_GROUPS } from "../decorations/decorations";

const NO_ENTRIES: never[] = [];

/**
 * Feeds the book's saved highlights and glossary names into the decorations;
 * stored word ranges are inclusive. Returns what the badges and annotation taps read.
 */
export function useDecorationData(
	decorations: Decorations | null,
	input: { bookId: string; text: string; wordIndex: WordIndex; glossaryUnderline: boolean },
) {
	const { data: highlights = NO_ENTRIES } = queryHooks.useHighlights(input.bookId);
	const { data: glossary = NO_ENTRIES } = queryHooks.useGlossary(input.bookId);
	const { paragraphs, paragraphOffsets } = useMemo(
		() => buildParagraphIndex(input.text),
		[input.text],
	);
	const glossaryRanges = useGlossaryDecorations({
		entries: glossary,
		paragraphs,
		paragraphOffsets,
		enabled: input.glossaryUnderline,
		wordIndex: input.wordIndex,
	});

	useEffect(() => {
		if (!decorations) return;
		for (const color of HIGHLIGHT_GROUPS) {
			const spans = highlights
				.filter((h) => h.color === color)
				.map((h) => ({ start: h.startWord, end: h.endWord + 1 }));
			decorations.set(`highlight-${color}`, spans);
		}
	}, [decorations, highlights]);

	useEffect(() => {
		if (!decorations) return;
		const spans = [...glossaryRanges.values()]
			.flat()
			.map((g) => ({ start: g.startWord, end: g.endWord + 1 }));
		decorations.set("glossary", spans);
	}, [decorations, glossaryRanges]);
	return { highlights, glossary, glossaryRanges, paragraphs, paragraphOffsets };
}
