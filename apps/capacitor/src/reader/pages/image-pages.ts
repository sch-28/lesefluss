import type { ComicArchive } from "@lesefluss/book-import/comic/archive";
import { PAGE_HEAD_BYTES, pageImageOf } from "@lesefluss/book-import/comic/page-image";
import { openOriginal } from "@/services/originals";
import { holdOriginal } from "@/services/originals/locks";
import { abortError, drawImage } from "./comic-draw";
import { PagesOpenFailure, pagesOpenErrorOf } from "./page-errors";
import type { PageRenderer, PageSize } from "./page-renderer";
import type { Direction } from "./page-zoom";

export type OpenedImages = {
	comic: ComicArchive;
	direction: Direction | undefined;
	spreadHints?: PageRenderer["spreadHints"];
};

/** Opens an archive of page pictures in an original file as a renderer; rejects with a `PagesOpenFailure`. */
export async function openImagePages(
	filePath: string,
	open: (source: Awaited<ReturnType<typeof openOriginal>>) => Promise<OpenedImages>,
): Promise<PageRenderer> {
	const release = holdOriginal(filePath);
	try {
		const source = await openOriginal(filePath).catch(() => {
			throw new PagesOpenFailure("unreadable");
		});
		const opened = await open(source).catch((err) => {
			throw new PagesOpenFailure(pagesOpenErrorOf(err));
		});
		return comicRenderer(opened, release);
	} catch (err) {
		release();
		throw err;
	}
}

function comicRenderer(
	{ comic, direction, spreadHints }: OpenedImages,
	release: () => void,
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
		const known = sizes[index];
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
		...(comic.coverIndex !== null && { coverIndex: comic.coverIndex }),
		doublePages: comic.doublePages,
		size: (index) => sizes[index] ?? null,
		measure,
		draw: (index, scale, signal) =>
			serial(async () => {
				if (signal.aborted) throw abortError();
				const bytes = await comic.readPage(index);
				if (signal.aborted) throw abortError();
				return drawImage(bytes, scale, signal);
			}),
		close: async () => release(),
	};
}
