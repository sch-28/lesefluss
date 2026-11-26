import { PAGE_FILE_CAPS } from "@lesefluss/core";

/**
 * The one set of pdf.js options every untrusted PDF opens with, for the importer
 * and the page view alike. `openPdf` spreads it last, so no caller can turn any
 * of it back on.
 */
export const UNTRUSTED_PDF_SETTINGS = Object.freeze({
	// pdf.js 6 dropped the option along with its eval path; kept so an older
	// pdf.js resolved by mistake still never compiles font code.
	isEvalSupported: false,
	enableXfa: false,
	isImageDecoderSupported: false,
	// The main thread fetches the data files, so they go through the service
	// worker's cache like every other app file.
	useWorkerFetch: false,
	disableWorkerRendering: true,
	maxImageSize: 2 ** 25,
	canvasMaxAreaInBytes: 2 ** 27,
	cMapPacked: true,
	rangeChunkSize: 2 ** 16,
	disableAutoFetch: true,
	disableStream: true,
});

/** Larger files are refused before pdf.js sees a byte (spike E7). */
export const PDF_MAX_BYTES = PAGE_FILE_CAPS.pdf;

/**
 * pdf.js asks for a whole file in one range when its cross-reference table is
 * broken; past this a request is refused rather than read (spike E7).
 */
export const PDF_MAX_RANGE_BYTES = 64 * 1024 * 1024;

/** The worker keeps every byte it loaded until the document is destroyed (spike E7). */
export const PDF_REOPEN_AFTER_BYTES = 150 * 1024 * 1024;

export const PDF_PAGE_CACHE_SIZE = 16;
