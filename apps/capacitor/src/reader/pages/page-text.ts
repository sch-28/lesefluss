import { type PageRotation, type TokenizerVersion, type WordIndex, wordPos } from "@lesefluss/core";
import type { PageMap } from "@/services/page-maps/build";
import { log } from "@/utils/log";
import type { PageRenderer } from "./page-renderer";
import { type BookSlice, type PageWord, pageWordsOf } from "./page-words";

/** Enough for every page a view keeps mounted (a spread and its neighbours, the strip's range). */
const KEPT_PAGES = 12;
/** A page past the map's last link is matched against this many of the book's words at most. */
const LAST_PAGE_WORDS = 4000;

/** The book's own words, there once the text has loaded: what a page's words are linked to. */
export type BookText = { index: WordIndex; map: PageMap };

/**
 * The words of an open PDF's pages, read from the file (unturned) and kept for the few pages
 * shown; `rotation` is how the view turns them. `words` answers at once, null until `load` read it.
 */
export type PageText = {
	readonly rotation: PageRotation;
	/** The book's language, for looking a word up. */
	readonly lang: string | null;
	words(index: number): readonly PageWord[] | null;
	load(index: number): Promise<readonly PageWord[]>;
};

export function createPageText(
	file: PageRenderer,
	options: {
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

/** The book's words from the page's linked start to the next linked page's; null on an unlinked page. */
function sliceOf({ index, map }: BookText, page: number): BookSlice | null {
	const start = map.starts[page];
	if (start === null || start === undefined) return null;
	let end = Math.min(index.wordCount, start + LAST_PAGE_WORDS);
	for (let next = page + 1; next < map.starts.length; next++) {
		const at = map.starts[next];
		if (at === null || at === undefined) continue;
		end = Math.min(end, at);
		break;
	}
	const words: string[] = [];
	for (let at = start; at < end; at++) words.push(index.wordAt(wordPos(at)).word);
	return { start, words };
}
