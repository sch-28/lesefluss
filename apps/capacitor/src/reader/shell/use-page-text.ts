import { type PageRotation, tokenizerVersionOf, type WordIndex } from "@lesefluss/core";
import { useMemo } from "react";
import { queryHooks } from "@/services/db/hooks";
import type { Book } from "@/services/db/schema";
import type { PageMap } from "@/services/page-maps/build";
import type { PageRenderer } from "../pages/page-renderer";
import { createPageText, type PageText } from "../pages/page-text";
import type { PagePositions, ShownPage } from "./layout-views/page-positions";
import { usePdfSearch } from "./page-search";
import { useHereWord } from "./use-here-word";

/** The words of a PDF's pages, the kept word's mark, and the search over the book's words. */
export function usePdfWords(
	file: PageRenderer,
	book: Book,
	on: {
		rotation: PageRotation;
		map: PageMap | null | undefined;
		shown: ShownPage | null;
		positions: PagePositions | null;
	},
) {
	const here = useHereWord(on.shown, on.positions, book.tokenizerVersion);
	const { text, index } = usePageText(file, book, on.rotation, on.map);
	return { text, here, search: usePdfSearch(book, index, on.map) };
}

/**
 * The words of a PDF's pages, read from the unturned file. The book's own words load only once
 * the map links a page to them, so a page's words can say which book word each is.
 */
function usePageText(
	file: PageRenderer,
	book: Book,
	rotation: PageRotation,
	map: PageMap | null | undefined,
): { text: PageText | null; index: WordIndex | null } {
	const isLinked = map?.starts.some((start) => start !== null) ?? false;
	const { id, language, tokenizerVersion } = book;
	// Text view's cached copy: switching views keeps one index of the book, not two.
	const index = queryHooks.useBookWordIndex(id, { enabled: isLinked }).data ?? null;
	const text = useMemo(
		() =>
			createPageText(file, {
				bookId: id,
				rotation,
				lang: language,
				version: tokenizerVersionOf(tokenizerVersion),
				book: index && map ? { index, map } : null,
			}),
		[file, id, rotation, language, tokenizerVersion, index, map],
	);
	return { text, index };
}
