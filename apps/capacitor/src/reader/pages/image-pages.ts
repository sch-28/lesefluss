import type { ComicArchive } from "@lesefluss/book-import/comic/archive";
import { PAGE_HEAD_BYTES, pageImageOf } from "@lesefluss/book-import/comic/page-image";
import type { ByteSource } from "@/services/originals/paths";
import { abortError, drawImage } from "./comic-draw";
import { MAX_PARALLEL_DRAWS } from "./draw-lanes";
import { drawTextPage } from "./fxl-frame";
import { drawPage } from "./image-page";
import { createLimit } from "./limit";
import { PagesOpenFailure, pagesOpenErrorOf } from "./page-errors";
import type { PageRenderer, PageSize } from "./page-renderer";
import type { Direction } from "./page-zoom";
import type { PagesFile } from "./pages-file";

/** A fixed-layout EPUB's text pages, by index, and each one's sanitized document. */
export type TextPages = {
	sizes: ReadonlyMap<number, PageSize>;
	html(index: number): Promise<string>;
};

export type OpenedImages = {
	comic: ComicArchive;
	textPages?: TextPages;
	direction: Direction | undefined;
	spreadHints?: PageRenderer["spreadHints"];
	outline?: PageRenderer["outline"];
};

/** Opens an archive of pages in a book's file as a renderer; rejects with a `PagesOpenFailure`. */
export async function openImagePages(
	file: PagesFile,
	open: (source: ByteSource) => Promise<OpenedImages>,
): Promise<PageRenderer> {
	const release = file.hold();
	try {
		const source = await file.open().catch((err) => {
			throw new PagesOpenFailure(pagesOpenErrorOf(err));
		});
		const opened = await open(source).catch((err) => {
			throw new PagesOpenFailure(pagesOpenErrorOf(err));
		});
		return comicRenderer(opened, release, file.isStreamed === true);
	} catch (err) {
		release();
		throw err;
	}
}

function comicRenderer(
	{ comic, direction, spreadHints, textPages, outline }: OpenedImages,
	release: () => void,
	isStreamed: boolean,
): PageRenderer {
	const pageCount = comic.pages.length;
	const sizes: (PageSize | null)[] = new Array(pageCount).fill(null);
	// An aborted read or decode cannot be stopped, so a draw past the limit waits for one instead of piling up.
	const limited = createLimit(MAX_PARALLEL_DRAWS);
	const measure = async (index: number) => {
		const known = sizes[index] ?? textPages?.sizes.get(index);
		if (known) return known;
		let image = pageImageOf(await comic.readPageHead(index, PAGE_HEAD_BYTES));
		if (!image && comic.pages[index].size > PAGE_HEAD_BYTES)
			image = pageImageOf(await limited(() => comic.readPage(index)));
		if (!image) throw new Error("COMIC_PAGE_NOT_IMAGE");
		sizes[index] = image.size;
		return image.size;
	};
	const bytesOf = async (index: number, signal: AbortSignal) => {
		if (signal.aborted) throw abortError();
		const bytes = await comic.readPage(index);
		if (signal.aborted) throw abortError();
		return bytes;
	};
	return {
		pageCount,
		...(direction && { direction }),
		...(spreadHints && { spreadHints }),
		...(outline && outline.length > 0 && { outline }),
		...(comic.coverIndex !== null && { coverIndex: comic.coverIndex }),
		doublePages: comic.doublePages,
		...(isStreamed && { isStreamed }),
		drawsAtOnce: MAX_PARALLEL_DRAWS,
		size: (index) => sizes[index] ?? textPages?.sizes.get(index) ?? null,
		measure,
		sharpestAt: 1,
		draw: (index, scale, signal) =>
			limited(async () => {
				if (signal.aborted) throw abortError();
				const textSize = textPages?.sizes.get(index);
				if (textPages && textSize) {
					const html = await textPages.html(index);
					if (signal.aborted) throw abortError();
					return drawTextPage(html, textSize, scale);
				}
				return drawPage(await bytesOf(index, signal), scale, signal);
			}),
		drawArea: (index, scale, area, signal) =>
			limited(async () =>
				textPages?.sizes.has(index)
					? null
					: drawImage(await bytesOf(index, signal), scale, signal, area),
			),
		close: async () => release(),
	};
}
