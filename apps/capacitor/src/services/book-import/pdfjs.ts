let pdfjs: ReturnType<typeof importPdfjs> | null = null;

async function importPdfjs() {
	const mod = await import("pdfjs-dist/legacy/build/pdf.mjs");
	const { default: Worker } = await import("pdfjs-dist/legacy/build/pdf.worker.mjs?worker");
	mod.GlobalWorkerOptions.workerPort = new Worker();
	return mod;
}

/**
 * pdf.js, kept out of the main chunk. One module and one worker for the importer
 * and every page view: `workerPort` is global to the module, so a second loader
 * would swap it under the first and leave a worker that is never ended.
 */
export function loadPdfjs() {
	pdfjs ??= importPdfjs();
	pdfjs.catch(() => {
		pdfjs = null;
	});
	return pdfjs;
}

/** Makes pdf.js workers apart from the shared one, for `ownWorker`. */
export async function pdfWorkerFactory(): Promise<() => Worker> {
	const { default: PdfWorker } = await import("pdfjs-dist/legacy/build/pdf.worker.mjs?worker");
	return () => new PdfWorker();
}
