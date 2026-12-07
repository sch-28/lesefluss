import { openComicPages, openFixedLayoutPages } from "./comic-pages";
import type { PagesFile } from "./pages-file";
import { openPdfPages } from "./pdf-pages";
import { openStreamPages } from "./stream-pages";

export async function openBookPages(file: PagesFile) {
	const format = await file.format();
	if (format === "pse") return openStreamPages(file);
	if (format === "cbz") return openComicPages(file);
	return format === "epub" ? openFixedLayoutPages(file) : openPdfPages(file);
}
