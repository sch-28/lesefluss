import type { ComicArchive } from "@lesefluss/book-import/comic/archive";
import { PAGE_HEAD_BYTES, pageImageOf } from "@lesefluss/book-import/comic/page-image";
import { createLimit } from "./limit";
import type { PageSize } from "./page-renderer";
import { sharedReads } from "./shared-reads";

const STREAMED_MEASURES = 2;

/**
 * Measures a comic page into `sizes` from its header, or from the whole page read
 * under `limited` when the header names no size; a page whose size is `known` is not read.
 */
export function comicMeasure(
	comic: ComicArchive,
	sizes: (PageSize | null)[],
	known: (index: number) => PageSize | null,
	limited: ReturnType<typeof createLimit>,
	isStreamed: boolean,
) {
	// A streamed file's reads share the browser's few connections per host: the
	// measures of pages a fling passed would hold back the pages it lands on.
	const heads = createLimit(isStreamed ? STREAMED_MEASURES : Number.POSITIVE_INFINITY);
	const headOf = (index: number) => () => comic.readPageHead(index, PAGE_HEAD_BYTES);
	const readSize = async (index: number, signal?: AbortSignal): Promise<PageSize> => {
		let image = pageImageOf(await heads(headOf(index), signal));
		if (!image && comic.pages[index].size > PAGE_HEAD_BYTES)
			image = pageImageOf(await limited(() => comic.readPage(index), signal));
		if (!image) throw new Error("COMIC_PAGE_NOT_IMAGE");
		sizes[index] = image.size;
		return image.size;
	};
	const read = sharedReads(readSize);
	return async (index: number, signal?: AbortSignal) => known(index) ?? read(index, signal);
}
