import { openPdfSession } from "@lesefluss/book-import/pdf/session";
import type { PDFPageProxy } from "pdfjs-dist";
import { pdfAssetUrls } from "@/services/book-import/pdf-assets";
import { loadPdfjs } from "@/services/book-import/pdfjs";
import { MAX_IMPORT_BYTES, readOriginalFile } from "@/services/book-import/sources/read-file";
import { holdOriginal } from "@/services/originals/locks";
import type { DrawnPage, PageRenderer, PageSize, PagesOpenError } from "./page-renderer";

export class PagesOpenFailure extends Error {
	constructor(readonly reason: PagesOpenError) {
		super(reason);
	}
}

function reasonOf(err: unknown): PagesOpenError {
	const code = err instanceof Error ? err.message : "";
	if (code === "PDF_TOO_LARGE" || code === "PDF_DAMAGED_TOO_LARGE") return "too-large";
	if (code === "PDF_ENCRYPTED") return "encrypted";
	if (code === "PDF_DAMAGED") return "damaged";
	return "unreadable";
}

const abortError = () => new DOMException("Aborted", "AbortError");

/** Draws `page` into a fresh canvas, cancelling the render once `signal` aborts. */
async function drawPage(
	page: PDFPageProxy,
	scale: number,
	signal: AbortSignal,
): Promise<DrawnPage> {
	if (signal.aborted) throw abortError();
	const viewport = page.getViewport({ scale });
	const canvas = document.createElement("canvas");
	canvas.width = Math.max(1, Math.floor(viewport.width));
	canvas.height = Math.max(1, Math.floor(viewport.height));
	// Zeroing the size frees the bitmap now; a dropped canvas waits for the GC.
	const release = () => {
		canvas.width = 0;
		canvas.height = 0;
	};
	// ui-rules-allow: hex-colour -- pdf.js paints the page ground; a page is white in every theme
	const task = page.render({ canvas, viewport, background: "#ffffff" });
	const cancel = () => task.cancel();
	signal.addEventListener("abort", cancel, { once: true });
	try {
		await task.promise;
	} catch (err) {
		release();
		throw signal.aborted ? abortError() : err;
	} finally {
		signal.removeEventListener("abort", cancel);
		page.cleanup();
	}
	return { element: canvas, scale, release };
}

/**
 * The pages of a PDF book's original file. Reads the whole file: range reads are
 * LESE-262.25. Rejects with a `PagesOpenFailure`.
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

async function openHeld(filePath: string, release: () => void): Promise<PageRenderer> {
	let data: ArrayBuffer;
	try {
		data = await readOriginalFile(filePath);
	} catch {
		throw new PagesOpenFailure("unreadable");
	}
	if (data.byteLength > MAX_IMPORT_BYTES) throw new PagesOpenFailure("too-large");
	const source = { data };
	const session = await openPdfSession(source, { loadPdfjs, assets: pdfAssetUrls() }).catch(
		(err) => {
			throw new PagesOpenFailure(reasonOf(err));
		},
	);
	// pdf.js holds its own copy; a session opened from `data` never reopens, so
	// the file's bytes can go.
	source.data = new ArrayBuffer(0);
	data = source.data;

	const sizes: (PageSize | null)[] = new Array(session.numPages).fill(null);
	const measure = async (index: number) => {
		const known = sizes[index];
		if (known) return known;
		const page = await session.page(index + 1);
		const { width, height } = page.getViewport({ scale: 1 });
		// A crafted /UserUnit can stretch a page to Infinity or shrink it to 0.
		const isDrawable = (side: number) => side > 0 && Number.isFinite(side);
		if (!isDrawable(width) || !isDrawable(height)) throw new Error("PDF_PAGE_SIZE");
		const size = { width, height };
		sizes[index] = size;
		return size;
	};

	return {
		pageCount: session.numPages,
		size: (index) => sizes[index] ?? null,
		measure,
		async draw(index, scale, signal) {
			session.setCurrentPage(index + 1);
			const page = await session.page(index + 1);
			return drawPage(page, scale, signal);
		},
		close: () => {
			release();
			return session.close();
		},
	};
}
