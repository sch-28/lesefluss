import { useQuery } from "@tanstack/react-query";
import type { Book } from "../db/schema";
import { useReaderView } from "../reader-view";
import { pageLocator } from "./build";
import { currentPageMap, type PageMap } from "./index";

/** A text PDF's real pages over its words: what its screens count while it is read as Pages. */
export type PdfPages = {
	pageCount: number;
	/** The 0-based page a word is on; a word before the first linked page is on the first page. */
	pageOf: (word: number) => number;
};

export function pdfPagesOf(map: PageMap): PdfPages {
	const locate = pageLocator(map);
	return { pageCount: map.starts.length, pageOf: (word) => locate(word) ?? 0 };
}

/**
 * The book's PDF pages when it is a text PDF read as Pages on this device and its
 * pages are linked; null when not, undefined while that is being found out.
 */
export function usePdfPages(book: Book | null | undefined): PdfPages | null | undefined {
	const view = useReaderView(book?.id ?? "");
	const isPdfPages =
		!!book &&
		view === "pages" &&
		book.fileFormat === "pdf" &&
		book.positionUnit !== "page" &&
		book.wordCount > 0;
	const { data, isPending } = useQuery({
		queryKey: [
			"pdf-pages",
			book?.id,
			book?.originalSha256,
			book?.filePath,
			book?.contentRev,
			book?.tokenizerVersion,
			book?.wordCount,
		],
		queryFn: async () => {
			const map = book ? await currentPageMap(book) : null;
			return map ? pdfPagesOf(map) : null;
		},
		enabled: isPdfPages,
		// The reader stores the map after this may have cached none; a mount reads it again.
		staleTime: 0,
	});
	if (!isPdfPages) return null;
	return isPending ? undefined : (data ?? null);
}
