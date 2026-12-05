import { openComicArchive } from "@lesefluss/book-import/comic/archive";
import { openFixedLayoutArchive } from "@lesefluss/book-import/comic/fxl";
import { openImagePages } from "./image-pages";
import type { PagesFile } from "./pages-file";

/**
 * The pages of a comic's original file: each page is read, by range, only when
 * it is measured or drawn, and decoded no larger than it is drawn, up to three at once.
 * Rejects with a `PagesOpenFailure`.
 */
export const openComicPages = (file: PagesFile) =>
	openImagePages(file, async (source) => {
		const comic = await openComicArchive(source, undefined, { streamed: file.isStreamed });
		return { comic, direction: comic.info?.isRightToLeft ? ("rtl" as const) : undefined };
	});

/** A fixed-layout EPUB, read like a comic: its picture pages as images, its text pages laid out. */
export const openFixedLayoutPages = (file: PagesFile) =>
	openImagePages(file, async (source) => {
		const comic = await openFixedLayoutArchive(source);
		return {
			comic,
			direction: comic.direction ?? undefined,
			spreadHints: comic.spreadHints,
			outline: comic.outline,
			textPages: { sizes: comic.textPages, html: comic.pageHtml },
		};
	});
