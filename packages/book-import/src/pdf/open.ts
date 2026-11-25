import type { PDFDocumentProxy } from "pdfjs-dist";
import type { LoadPdfjs, PdfAssets, PdfDocumentLoadingTaskLike, PdfjsModuleLike } from "../types";
import { ensureReadableStreamAsyncIterator } from "../utils/stream-async-iterator";
import { createRangeTransport, type PdfByteSource } from "./range";
import { PDF_MAX_BYTES, UNTRUSTED_PDF_SETTINGS } from "./settings";

export type { PdfByteSource } from "./range";

/** A whole file in memory, or a source pdf.js reads range by range. */
export type PdfSource = { data: ArrayBuffer } | { bytes: PdfByteSource };

export type OpenPdfOptions = {
	loadPdfjs?: LoadPdfjs;
	assets?: PdfAssets;
	/** Bytes each range read handed to pdf.js; a document opened from `data` reports none. */
	onBytesRead?: (bytes: number) => void;
};

export type OpenedPdf = {
	doc: PDFDocumentProxy;
	/**
	 * `pending`, or the code that stopped the document once one has: pdf.js
	 * leaves its own promises waiting when a range is refused.
	 */
	guard<T>(pending: Promise<T>): Promise<T>;
	close(): Promise<void>;
};

/**
 * Opens an untrusted PDF with `UNTRUSTED_PDF_SETTINGS`. Rejects with a code the
 * UI names: PDF_TOO_LARGE, PDF_ENCRYPTED, PDF_DAMAGED, PDF_DAMAGED_TOO_LARGE or
 * FILE_READ_FAILED.
 */
export async function openPdf(source: PdfSource, options: OpenPdfOptions = {}): Promise<OpenedPdf> {
	const size = "data" in source ? source.data.byteLength : source.bytes.size;
	if (size > PDF_MAX_BYTES) throw new Error("PDF_TOO_LARGE");
	const pdfjs = await loadPdfjs(options.loadPdfjs);

	let stop: (err: Error) => void = () => undefined;
	const stopped = new Promise<never>((_, reject) => {
		stop = reject;
	});
	stopped.catch(() => undefined);
	let stoppedBy: Error | null = null;
	const guard = <T>(pending: Promise<T>) => Promise.race([pending, stopped]);
	let task: PdfDocumentLoadingTaskLike | null = null;
	const close = async () => {
		await task?.destroy?.().catch(() => undefined);
	};
	const input =
		"data" in source
			? // A copy: pdf.js transfers the buffer to its worker, and the caller still stores the original.
				{ data: source.data.slice(0) }
			: {
					range: createRangeTransport(pdfjs, source.bytes, {
						onRead: (bytes) => options.onBytesRead?.(bytes),
						onFail: (code) => {
							stoppedBy ??= new Error(code);
							stop(stoppedBy);
							// A range asked for while getDocument runs comes before `task` is set.
							queueMicrotask(() => void close());
						},
					}),
				};

	task = pdfjs.getDocument({ ...options.assets, ...input, ...UNTRUSTED_PDF_SETTINGS });
	try {
		const doc = (await guard(task.promise)) as PDFDocumentProxy;
		return { doc, guard, close };
	} catch (err) {
		await close();
		throw stoppedBy ?? namedError(err);
	}
}

const DAMAGED = new Set(["InvalidPDFException", "UnknownErrorException", "FormatError"]);

function namedError(err: unknown): unknown {
	const name = err && typeof err === "object" ? (err as { name?: unknown }).name : null;
	if (name === "PasswordException") return new Error("PDF_ENCRYPTED");
	if (typeof name === "string" && DAMAGED.has(name)) return new Error("PDF_DAMAGED");
	return err;
}

let defaultPdfjsPromise: Promise<PdfjsModuleLike> | null = null;
const injectedPdfjsPromises = new WeakMap<LoadPdfjs, Promise<PdfjsModuleLike>>();

/**
 * Imports pdf.js on first use, so it stays out of the main chunk. A browser app
 * injects a loader that sets up its bundler's worker first. A failed load is
 * forgotten, so the next PDF retries it.
 */
function loadPdfjs(loader?: LoadPdfjs): Promise<PdfjsModuleLike> {
	ensureReadableStreamAsyncIterator();
	if (loader) {
		const cached = injectedPdfjsPromises.get(loader);
		if (cached) return cached;
		const promise = loader().catch((err) => {
			injectedPdfjsPromises.delete(loader);
			throw err;
		});
		injectedPdfjsPromises.set(loader, promise);
		return promise;
	}
	if (!defaultPdfjsPromise) {
		defaultPdfjsPromise = (
			import("pdfjs-dist/legacy/build/pdf.mjs") as Promise<PdfjsModuleLike>
		).catch((err) => {
			defaultPdfjsPromise = null;
			throw err;
		});
	}
	return defaultPdfjsPromise;
}
