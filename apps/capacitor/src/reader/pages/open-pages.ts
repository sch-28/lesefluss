import { openComicPages, openFixedLayoutPages } from "./comic-pages";
import type { PageRenderer } from "./page-renderer";
import { openPdfPages } from "./pdf-pages";

/** The renderer for a kept original, by its extension: a comic's or a fixed-layout EPUB's images, or a PDF's pages. */
export function openBookPages(filePath: string): Promise<PageRenderer> {
	if (/\.cbz$/i.test(filePath)) return openComicPages(filePath);
	if (/\.epub$/i.test(filePath)) return openFixedLayoutPages(filePath);
	return openPdfPages(filePath);
}
