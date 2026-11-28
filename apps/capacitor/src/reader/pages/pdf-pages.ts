import { openPdfSession } from "@lesefluss/book-import/pdf/session";
import { pdfAssetUrls } from "@/services/book-import/pdf-assets";
import { loadPdfjs } from "@/services/book-import/pdfjs";
import { openOriginal } from "@/services/originals";
import { holdOriginal } from "@/services/originals/locks";
import type { ByteSource } from "@/services/originals/paths";
import { PagesOpenFailure, pagesOpenErrorOf } from "./page-errors";
import { pageFailReasonOf } from "./page-fail";
import type { PageRenderer, PageSize } from "./page-renderer";
import { drawPage } from "./pdf-draw";
import { linesOfPage } from "./pdf-lines";
import { linksOfPage } from "./pdf-links";

/**
 * The pages of a PDF book's original file, read range by range: only what the
 * pages shown need, never the whole file. Rejects with a `PagesOpenFailure`.
 */
export async function openPdfPages(filePath: string): Promise<PageRenderer> {
	const release = holdOriginal(filePath);
	try {
		return await openHeld(filePath, release);
	} catch (err) {
		release();
		throw err;
	}
}

const openSession = (bytes: ByteSource) =>
	openPdfSession({ bytes }, { loadPdfjs, assets: pdfAssetUrls() });

async function openHeld(filePath: string, release: () => void): Promise<PageRenderer> {
	const bytes = await openOriginal(filePath).catch(() => {
		throw new PagesOpenFailure("unreadable");
	});
	let session = await openSession(bytes).catch((err) => {
		throw new PagesOpenFailure(pagesOpenErrorOf(err));
	});
	const pageCount = session.numPages;
	// A failed range read stops pdf.js's document for good; the next page opens a fresh one, so Try again can work.
	let isStale = false;
	let reopening: Promise<void> | null = null;
	const live = async () => {
		if (isStale) {
			reopening ??= (async () => {
				try {
					await session.close().catch(() => undefined);
					session = await openSession(bytes);
					isStale = false;
				} finally {
					reopening = null;
				}
			})();
			await reopening;
		}
		return session;
	};
	const pageOf = async (pageNumber: number) => {
		const opened = await live();
		try {
			return await opened.page(pageNumber);
		} catch (err) {
			if (pageFailReasonOf(err) === "device" && opened === session) isStale = true;
			throw err;
		}
	};

	const sizes: (PageSize | null)[] = new Array(pageCount).fill(null);
	const measure = async (index: number) => {
		const known = sizes[index];
		if (known) return known;
		const page = await pageOf(index + 1);
		const { width, height } = page.getViewport({ scale: 1 });
		// A crafted /UserUnit can stretch a page to Infinity or shrink it to 0.
		if (![width, height].every((side) => side > 0 && Number.isFinite(side)))
			throw new Error("PDF_PAGE_SIZE");
		const size = { width, height };
		sizes[index] = size;
		return size;
	};

	return {
		pageCount,
		size: (index) => sizes[index] ?? null,
		measure,
		async draw(index, scale, signal) {
			session.setCurrentPage(index + 1);
			return drawPage(await pageOf(index + 1), scale, signal);
		},
		textLines: async (index) => linesOfPage(await pageOf(index + 1)),
		links: async (index) => linksOfPage(await pageOf(index + 1), session.doc),
		close: async () => {
			release();
			await reopening?.catch(() => undefined);
			await session.close();
		},
	};
}
