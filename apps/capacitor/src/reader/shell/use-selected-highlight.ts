import { useSavedHighlight } from "@/pages/reader/use-saved-highlight";
import type { Book } from "@/services/db/schema";
import type { ShownSelection, WordSelection } from "../input/selection";
import type { BookModel } from "../model/book-model";

export function textOf({ text, wordChars }: BookModel, words: WordSelection): string {
	const end = words.end + 1 < wordChars.length ? wordChars[words.end + 1] : text.length;
	return text.slice(wordChars[words.start], end).trim();
}

/** The saved highlight the reader's own selection shows. */
export const useSelectedHighlight = (book: Book, model: BookModel, selection: ShownSelection) =>
	useSavedHighlight(book.id, selection.words, {
		moving: selection.moving,
		textOf: (words) => textOf(model, words),
	});
