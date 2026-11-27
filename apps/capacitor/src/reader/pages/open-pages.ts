import { openComicPages } from "./comic-pages";
import type { PageRenderer } from "./page-renderer";
import { openPdfPages } from "./pdf-pages";

/** The renderer for a kept original, by its extension: a comic's images or a PDF's pages. */
export function openBookPages(filePath: string): Promise<PageRenderer> {
	return /\.cbz$/i.test(filePath) ? openComicPages(filePath) : openPdfPages(filePath);
}
