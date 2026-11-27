import { openComicArchive } from "@lesefluss/book-import/comic/archive";
import { openFixedLayoutArchive } from "@lesefluss/book-import/comic/fxl";
import { openImagePages } from "./image-pages";

/**
 * The pages of a comic's original file: each page is read, by range, only when
 * it is measured or drawn, and decoded no larger than it is drawn, one at a time.
 * Rejects with a `PagesOpenFailure`.
 */
export const openComicPages = (filePath: string) =>
	openImagePages(filePath, async (source) => {
		const comic = await openComicArchive(source);
		return { comic, direction: comic.info?.isRightToLeft ? ("rtl" as const) : undefined };
	});

/** A fixed-layout EPUB of page pictures, read like a comic. */
export const openFixedLayoutPages = (filePath: string) =>
	openImagePages(filePath, async (source) => {
		const comic = await openFixedLayoutArchive(source);
		return { comic, direction: comic.direction ?? undefined, spreadHints: comic.spreadHints };
	});
