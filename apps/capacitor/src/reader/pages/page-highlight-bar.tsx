import { useState } from "react";
import { HighlightNoteDrawer } from "@/pages/reader/highlight-note-drawer";
import type { HighlightColor } from "@/pages/reader/selection-toolbar";
import { useSavedHighlight } from "@/pages/reader/use-saved-highlight";
import { bookWordsOf } from "./page-highlights";
import type { PageText } from "./page-text";
import { type PageSelection, spanOf } from "./page-text-layer";
import type { PageWord } from "./page-words";

const NOT_LINKED = "This part of the page isn't linked to the book's text";

/**
 * What a page selection's toolbar does with highlights: a run linked to the book's words saves as a
 * highlight of those words, the text view's own, and a handle resizes it on let-go. Elsewhere
 * Highlight and Note say why they can't.
 */
export function usePageHighlightBar(
	text: PageText,
	selection: PageSelection,
	words: readonly PageWord[],
	onClose: () => void,
) {
	const { start, end } = spanOf(selection);
	const range = selection.opened?.words ?? bookWordsOf(words, start, end);
	const saved = useSavedHighlight(text.bookId, range, {
		moving: !!selection.moving,
		openedId: selection.opened?.id,
		textOf: (run) => text.bookText(run.start, run.end),
	});
	const [note, setNote] = useState<string | null>(null);
	return {
		isNoteOpen: note !== null,
		toolbar: {
			step: saved.savedId ? ("styled" as const) : ("actions" as const),
			selectedColor: (saved.savedRow?.color as HighlightColor | undefined) ?? null,
			onHighlight: () => void (saved.savedId ?? saved.create("yellow")),
			unsavableHint: range ? undefined : NOT_LINKED,
			onColorChange: saved.recolor,
			onNote: () => setNote(saved.savedRow?.note ?? ""),
			onDelete: () => {
				saved.remove();
				onClose();
			},
		},
		drawer: (
			<HighlightNoteDrawer
				note={note}
				onChange={setNote}
				onSave={() => {
					saved.saveNote(note);
					setNote(null);
				}}
			/>
		),
	};
}
