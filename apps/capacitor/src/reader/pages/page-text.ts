import type { PageRotation, TokenizerVersion } from "@lesefluss/core";
import { log } from "@/utils/log";
import { type BookText, bookTextOf, sliceOf } from "./book-text";
import type { PageRenderer } from "./page-renderer";
import { type PageWord, pageWordsOf } from "./page-words";

/** Enough for every page a view keeps mounted (a spread and its neighbours, the strip's range). */
const KEPT_PAGES = 12;
/**
 * The words of an open PDF's pages, read from the file (unturned) and kept for the few pages
 * shown; `rotation` is how the view turns them. `words` answers at once, null until `load` read it.
 */
export type PageText = {
	readonly rotation: PageRotation;
	/** The book's language, for looking a word up. */
	readonly lang: string | null;
	readonly bookId: string;
	/** The book's words `start` to `end` as saved text, empty until the book's words loaded. */
	bookText(start: number, end: number): string;
	words(index: number): readonly PageWord[] | null;
	load(index: number): Promise<readonly PageWord[]>;
};

export function createPageText(
	file: PageRenderer,
	options: {
		bookId: string;
		rotation: PageRotation;
		lang: string | null;
		version: TokenizerVersion;
		book: BookText | null;
	},
): PageText | null {
	const textLines = file.textLines?.bind(file);
	if (!textLines) return null;
	const { version, book } = options;
	const kept = new Map<number, readonly PageWord[]>();
	const loading = new Map<number, Promise<readonly PageWord[]>>();
	const keep = (index: number, words: readonly PageWord[]) => {
		kept.delete(index);
		kept.set(index, words);
		for (const old of kept.keys()) {
			if (kept.size <= KEPT_PAGES) break;
			kept.delete(old);
		}
	};
	return {
		rotation: options.rotation,
		lang: options.lang,
		bookId: options.bookId,
		bookText: (start, end) => (book ? bookTextOf(book.index, start, end) : ""),
		words(index) {
			const words = kept.get(index);
			if (words) keep(index, words);
			return words ?? null;
		},
		load(index) {
			const words = kept.get(index);
			if (words) return Promise.resolve(words);
			const waiting = loading.get(index);
			if (waiting) return waiting;
			const read = textLines(index)
				.then(
					(lines) => pageWordsOf(lines, version, book && sliceOf(book, index)),
					(err): PageWord[] => {
						log.warn("page-view", "the page's text could not be read:", err);
						return [];
					},
				)
				.then((words) => {
					loading.delete(index);
					keep(index, words);
					return words;
				});
			loading.set(index, read);
			return read;
		},
	};
}
