import { openComicPages, openFixedLayoutPages } from "./comic-pages";
import type { PagesFile } from "./pages-file";
import { openPdfPages } from "./pdf-pages";

/** The renderer for a book's file, by its format: a comic's or a fixed-layout EPUB's images, or a PDF's pages. */
export async function openBookPages(file: PagesFile) {
	const format = await file.format();
	if (format === "cbz") return openComicPages(file);
	if (format === "epub") return openFixedLayoutPages(file);
	return openPdfPages(file);
}
