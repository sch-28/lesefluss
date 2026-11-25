/**
 * The app's binding of the shared import pipeline: how a `RawInput` becomes a
 * staged payload, and how a staged payload becomes a `Book` row.
 *
 * Separate from `index.ts` so the entry points there and the folder-scan ones in
 * `batch.ts` can both build on it without the barrel importing its own consumer.
 */

import type { BookPayload, ImportPipelineOptions, RawInput } from "@lesefluss/book-import";
import { createFrameSectionHost, runImportPipeline } from "@lesefluss/book-import";
import type { Book } from "../db/schema";
import { isNewReaderOn } from "../reader-labs";
import { commitBook } from "./commit";
import { prepareImageOffThread } from "./image-prepare";
import { pdfAssetUrls } from "./pdf-assets";
import type { ImportExtras, StagedImport } from "./types";

export const pipelineOptions: ImportPipelineOptions = {
	loadPdfjs,
	pdfAssets: pdfAssetUrls(),
	prepareImage: prepareImageOffThread,
};

/**
 * What a new import runs with. With the labs reader on, a local file (EPUB,
 * TXT, Markdown, HTML, PDF) goes through the book-format importer, an EPUB
 * styled in a sandboxed frame, and an article fetched by URL through its
 * article importer, the one the extension's server import runs. Pasted text
 * and everything with labs off go through the legacy importers.
 */
export function importOptions(extras: ImportExtras = {}): ImportPipelineOptions {
	if (!isNewReaderOn()) return pipelineOptions;
	if (extras.source === "url") return { ...pipelineOptions, bookFormat: { article: true } };
	return {
		...pipelineOptions,
		bookFormat: { createSectionHost: () => createFrameSectionHost(document) },
	};
}

export async function parse(
	input: RawInput,
	extras: ImportExtras = {},
	onProgress?: (pct: number) => void,
): Promise<StagedImport> {
	const payload = await runImportPipeline(input, importOptions(extras), onProgress);
	assertReadable(payload);
	return { payload, extras };
}

/** A book with neither text nor images leaves the reader on its skeleton for good. */
export function assertReadable(payload: Pick<BookPayload, "content" | "images">): void {
	if (!payload.content.trim() && !payload.images?.length) throw new Error("FILE_EMPTY");
}

export async function parseAndCommit(
	input: RawInput,
	extras: ImportExtras = {},
	onProgress?: (pct: number) => void,
): Promise<Book> {
	const staged = await parse(input, extras, onProgress);
	return commitBook(staged.payload, staged.extras, undefined, { awaitBackgroundWork: true });
}

/**
 * Dynamically import pdfjs so it stays out of the main chunk, configuring the
 * bundler's worker before the module is handed to the parser.
 */
async function loadPdfjs() {
	const mod = await import("pdfjs-dist/legacy/build/pdf.mjs");
	const { default: Worker } = await import("pdfjs-dist/legacy/build/pdf.worker.mjs?worker");
	mod.GlobalWorkerOptions.workerPort = new Worker();
	return mod;
}
