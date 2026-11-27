import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import { type OpenedPdf, type OpenPdfOptions, openPdf, type PdfSource } from "./open";
import { PDF_PAGE_CACHE_SIZE, PDF_REOPEN_AFTER_BYTES } from "./settings";

type Cleanable = { cleanup(): unknown };

/** The pages last asked for; an evicted page frees its operator list and fonts. */
export class PageCache<P extends Cleanable> {
	readonly #pages = new Map<number, P>();

	constructor(readonly limit = PDF_PAGE_CACHE_SIZE) {}

	get(pageNumber: number): P | undefined {
		const page = this.#pages.get(pageNumber);
		if (page) {
			this.#pages.delete(pageNumber);
			this.#pages.set(pageNumber, page);
		}
		return page;
	}

	put(pageNumber: number, page: P): void {
		this.#pages.delete(pageNumber);
		this.#pages.set(pageNumber, page);
		for (const [oldest, evicted] of this.#pages) {
			if (this.#pages.size <= this.limit) break;
			this.#pages.delete(oldest);
			evicted.cleanup();
		}
	}

	/** Forgets every page without cleaning it: its document is being destroyed. */
	clear(): void {
		this.#pages.clear();
	}
}

export type PdfSessionOptions = OpenPdfOptions & {
	reopenAfterBytes?: number;
	pageCacheSize?: number;
	/**
	 * The document was destroyed and opened again; pages handed out before are
	 * dead and must be asked for again. `currentPage` is loaded already.
	 */
	onReopen?: (currentPage: number) => void;
};

export type PdfSession = {
	readonly numPages: number;
	/** The document open now; a reopen replaces it, so read it again after each `page`. */
	readonly doc: PDFDocumentProxy;
	/** The page the reader shows: the one a reopen loads first. */
	setCurrentPage(pageNumber: number): void;
	page(pageNumber: number): Promise<PDFPageProxy>;
	close(): Promise<void>;
};

/**
 * One open PDF for a page view. A ranged document is destroyed and reopened
 * once it has loaded `reopenAfterBytes` since its open finished, because pdf.js
 * keeps every loaded byte until then; the open's own reads do not count, since
 * every reopen reads them again. A document opened from `data` held all of its
 * bytes from the start, so it never is.
 */
export async function openPdfSession(
	source: PdfSource,
	options: PdfSessionOptions = {},
): Promise<PdfSession> {
	const reopenAfter = options.reopenAfterBytes ?? PDF_REOPEN_AFTER_BYTES;
	const pages = new PageCache<PDFPageProxy>(options.pageCacheSize);
	let loaded = 0;
	let current = 1;
	let queue: Promise<unknown> = Promise.resolve();

	const open = () =>
		openPdf(source, {
			...options,
			onBytesRead: (bytes) => {
				loaded += bytes;
				options.onBytesRead?.(bytes);
			},
		});
	let opened: OpenedPdf = await open();
	loaded = 0;

	const load = async (pageNumber: number) => {
		const cached = pages.get(pageNumber);
		if (cached) return cached;
		const page = await opened.guard(opened.doc.getPage(pageNumber));
		pages.put(pageNumber, page);
		return page;
	};

	let failed: unknown = null;
	const reopen = async () => {
		pages.clear();
		await opened.close();
		try {
			opened = await open();
			loaded = 0;
		} catch (err) {
			// `opened` is destroyed now; every later page gets the reopen's coded error.
			failed = err;
			throw err;
		}
		await load(current);
		options.onReopen?.(current);
	};

	const serial = <T>(run: () => Promise<T>): Promise<T> => {
		const next = queue.then(run);
		queue = next.catch(() => undefined);
		return next;
	};

	return {
		get numPages() {
			return opened.doc.numPages;
		},
		get doc() {
			return opened.doc;
		},
		setCurrentPage(pageNumber) {
			current = pageNumber;
		},
		page: (pageNumber) =>
			serial(async () => {
				if (failed) throw failed;
				if (loaded >= reopenAfter) await reopen();
				return load(pageNumber);
			}),
		close: () =>
			serial(async () => {
				pages.clear();
				await opened.close();
			}),
	};
}
