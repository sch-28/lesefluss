import type { ComicArchive } from "@lesefluss/book-import/comic/archive";
import { PAGE_HEAD_BYTES, pageImageOf } from "@lesefluss/book-import/comic/page-image";
import type { ByteSource } from "@/services/originals/paths";
import { abortError, drawImage } from "./comic-draw";
import { drawTextPage } from "./fxl-frame";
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
	// An aborted read or decode cannot be stopped, so the next one waits for it instead of piling up.
	let busy: Promise<unknown> = Promise.resolve();
	const serial = <T>(work: () => Promise<T>): Promise<T> => {
		const turn = busy.then(work);
		busy = turn.catch(() => undefined);
		return turn;
	};
	const measure = async (index: number) => {
		const known = sizes[index] ?? textPages?.sizes.get(index);
		if (known) return known;
		let image = pageImageOf(await comic.readPageHead(index, PAGE_HEAD_BYTES));
		if (!image && comic.pages[index].size > PAGE_HEAD_BYTES)
			image = pageImageOf(await serial(() => comic.readPage(index)));
		if (!image) throw new Error("COMIC_PAGE_NOT_IMAGE");
		sizes[index] = image.size;
		return image.size;
	};
	return {
		pageCount,
		...(direction && { direction }),
		...(spreadHints && { spreadHints }),
		...(outline && outline.length > 0 && { outline }),
		...(comic.coverIndex !== null && { coverIndex: comic.coverIndex }),
		doublePages: comic.doublePages,
		...(isStreamed && { isStreamed }),
		size: (index) => sizes[index] ?? textPages?.sizes.get(index) ?? null,
		measure,
		draw: (index, scale, signal) =>
			serial(async () => {
				if (signal.aborted) throw abortError();
				const textSize = textPages?.sizes.get(index);
				if (textPages && textSize) {
					const html = await textPages.html(index);
					if (signal.aborted) throw abortError();
					return drawTextPage(html, textSize, scale);
				}
				const bytes = await comic.readPage(index);
				if (signal.aborted) throw abortError();
				return drawImage(bytes, scale, signal);
			}),
		close: async () => release(),
	};
}
