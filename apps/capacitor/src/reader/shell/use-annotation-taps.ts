import type { WordIndex } from "@lesefluss/core";
import { glossaryEntryAt, highlightWordsAt } from "@/pages/reader/annotation-at";
import { useGlossaryEditor } from "@/pages/reader/use-glossary-editor";
import type { WordSelection } from "../input/selection";
import type { GlossaryInput } from "./glossary-entry-sheet";
import type { useDecorationData } from "./use-decoration-data";
import type { LayoutView } from "./use-layout-view";

/** The word tapped, and the words of the glossary badge and the comment marker drawn there. */
export type AnnotationTap = {
	word: number | null;
	badge: number | null;
	discussion: number | null;
};

/**
 * A tap on a highlight selects it, so the selection bar offers its colour, note
 * and delete, and so does a long press there (`longPressRef`); a tap on a
 * glossary term or badge opens its entry. Neither moves the reading position.
 */
export function useAnnotationTaps(
	view: LayoutView | null,
	data: ReturnType<typeof useDecorationData>,
	book: { id: string; wordIndex: WordIndex },
	longPressRef: { current: (word: number) => WordSelection | null },
) {
	const editor = useGlossaryEditor(book.id, data.glossary);
	longPressRef.current = (word) => highlightWordsAt(data.highlights, word);
	const tap = ({ word, badge }: AnnotationTap) => {
		const words = badge === null && word !== null && highlightWordsAt(data.highlights, word);
		// A highlight only partly mounted can't be selected; the tap then goes on as a plain tap.
		if (words && view?.input.select(words)) return true;
		const at = badge ?? word;
		const entry = at === null ? undefined : glossaryEntryAt(data.glossaryRanges, data.glossary, at);
		if (entry) editor.open(entry);
		return !!entry;
	};
	const glossary: GlossaryInput = {
		editor,
		paragraphs: data.paragraphs,
		paragraphOffsets: data.paragraphOffsets,
		wordIndex: book.wordIndex,
	};
	return { tap, glossary };
}
