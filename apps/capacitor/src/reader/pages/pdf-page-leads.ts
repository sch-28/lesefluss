import { extractPageText, pageLead } from "@lesefluss/book-import/parsers/pdf";
import { openPdfSession } from "@lesefluss/book-import/pdf/session";
import { pdfAssetUrls } from "@/services/book-import/pdf-assets";
import { loadPdfjs, pdfWorkerFactory } from "@/services/book-import/pdfjs";
import { openOriginal } from "@/services/originals";
import { holdOriginal } from "@/services/originals/locks";

export const LEADS_REOPEN_AFTER_BYTES = 32 * 1024 * 1024;

/**
 * Each page's opening text, for linking the pages of a PDF imported before the import kept them,
 * in a session of its own. `onPage` gets the pages read so far; an abort stops at the next page.
 * Own worker, one cached page and frequent reopens, so the pass over every page holds little.
 */
export async function readPdfPageLeads(
	filePath: string,
	onPage: (done: number, total: number) => void,
	signal: AbortSignal,
): Promise<string[] | null> {
	const release = holdOriginal(filePath);
	try {
		const session = await openPdfSession(
			{ bytes: await openOriginal(filePath) },
			{
				loadPdfjs,
				assets: pdfAssetUrls(),
				ownWorker: await pdfWorkerFactory(),
				reopenAfterBytes: LEADS_REOPEN_AFTER_BYTES,
				pageCacheSize: 1,
			},
		);
		try {
			const leads: string[] = [];
			for (let pageNumber = 1; pageNumber <= session.numPages; pageNumber++) {
				if (signal.aborted) return null;
				const page = await session.page(pageNumber);
				leads.push(pageLead(await extractPageText(page)));
				onPage(pageNumber, session.numPages);
			}
			return leads;
		} finally {
			await session.close();
		}
	} finally {
		release();
	}
}
