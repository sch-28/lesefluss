import { pageImageOf } from "@lesefluss/book-import/comic/page-image";
import type { PageStream } from "@/services/connectors/storage-source";
import { abortError, drawImage } from "./comic-draw";
import { MAX_PARALLEL_DRAWS } from "./draw-lanes";
import { createLimit } from "./limit";
import type { PageRect } from "./page-content";
import { PagesOpenFailure, pagesOpenErrorOf } from "./page-errors";
import type { PageRenderer, PageSize } from "./page-renderer";
import type { PagesFile } from "./pages-file";

/** Pages kept in memory: a few around the reader, whichever bound is reached first. */
const CACHE_PAGES = 12;
const CACHE_BYTES = 96 * 1024 * 1024;
const READ_AHEAD = 2;
const MAX_READS = 3;

/** A catalog's page stream as a renderer; rejects with a `PagesOpenFailure`. */
export async function openStreamPages(file: PagesFile): Promise<PageRenderer> {
	const release = file.hold();
	try {
		if (!file.openPageStream) throw new Error("STREAM_KEEP_OFFLINE");
		const { stream, pageCount } = await file.openPageStream().catch((err) => {
			throw new PagesOpenFailure(pagesOpenErrorOf(err));
		});
		return streamRenderer(stream, pageCount, release);
	} catch (err) {
		release();
		throw err;
	}
}

/**
 * Shows `pageCount` pages, the book's own count, whatever the stream says:
 * a page the stream does not have fails alone. Each page is fetched once
 * and kept a while; the next pages are fetched ahead.
 */
export function streamRenderer(
	stream: PageStream,
	pageCount: number,
	release: () => void = () => {},
): PageRenderer {
	const sizes: (PageSize | null)[] = new Array(pageCount).fill(null);
	const cache = new Map<number, { bytes: Promise<Uint8Array>; size: number }>();
	const reads = createLimit(MAX_READS);
	// An aborted decode cannot be stopped, so a draw waits for one instead of piling up.
	const draws = createLimit(MAX_PARALLEL_DRAWS);
	let closed = false;

	const trim = (keep: number) => {
		let bytes = 0;
		for (const entry of cache.values()) bytes += entry.size;
		for (const [index, entry] of cache) {
			if (cache.size <= CACHE_PAGES && bytes <= CACHE_BYTES) break;
			// A page still on its way is kept: dropping it would only fetch it twice.
			if (index === keep || entry.size === 0) continue;
			cache.delete(index);
			bytes -= entry.size;
		}
	};

	const fetchPage = (index: number): Promise<Uint8Array> => {
		const known = cache.get(index);
		if (known) {
			cache.delete(index);
			cache.set(index, known);
			return known.bytes;
		}
		if (index >= stream.count) return Promise.reject(new Error("PAGE_NOT_IN_STREAM"));
		const entry = { bytes: reads(() => stream.readPage(index)), size: 0 };
		cache.set(index, entry);
		entry.bytes.then(
			(bytes) => {
				entry.size = bytes.byteLength;
				trim(index);
			},
			() => {
				if (cache.get(index) === entry) cache.delete(index);
			},
		);
		return entry.bytes;
	};

	const readAhead = (index: number) => {
		for (let next = index + 1; next <= index + READ_AHEAD; next++) {
			if (closed || next >= pageCount || next >= stream.count || cache.has(next)) continue;
			fetchPage(next).catch(() => {});
		}
	};

	const pageBytes = (index: number) => {
		if (closed || index < 0 || index >= pageCount)
			return Promise.reject(new Error("PAGE_NOT_IN_STREAM"));
		const bytes = fetchPage(index);
		readAhead(index);
		return bytes;
	};

	const drawn = async (index: number, scale: number, signal: AbortSignal, area?: PageRect) => {
		if (signal.aborted) throw abortError();
		const bytes = await pageBytes(index);
		return draws(async () => {
			if (signal.aborted) throw abortError();
			return drawImage(bytes, scale, signal, area);
		});
	};

	return {
		pageCount,
		isStreamed: true,
		drawsAtOnce: MAX_PARALLEL_DRAWS,
		size: (index) => sizes[index] ?? null,
		async measure(index) {
			const known = sizes[index];
			if (known) return known;
			const image = pageImageOf(await pageBytes(index));
			if (!image) throw new Error("COMIC_PAGE_NOT_IMAGE");
			sizes[index] = image.size;
			return image.size;
		},
		sharpestAt: 1,
		draw: (index, scale, signal) => drawn(index, scale, signal),
		drawArea: (index, scale, area, signal) => drawn(index, scale, signal, area),
		async close() {
			closed = true;
			cache.clear();
			release();
		},
	};
}
