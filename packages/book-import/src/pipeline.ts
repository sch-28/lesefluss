import { pickParser } from "./parsers/registry";
import type { BookPayload, ImportPipelineOptions, ProgressCallback, RawInput } from "./types";

/**
 * Each book records the version it was imported with, so the upgrade pipeline
 * can tell which books an older importer made. The legacy importers stay at 1
 * for good: the book-format importer replaces them rather than being revised.
 */
export const IMPORTER_VERSION = 1;

/**
 * The version of a book the book-format importer made, which carries markup.
 * Bump this one when that importer's text or markup changes; it shares the
 * number space with `IMPORTER_VERSION` and stays above it.
 */
export const BOOK_FORMAT_IMPORTER_VERSION = 2;

/**
 * The one and only path from a `RawInput` to a parsed `BookPayload`.
 *
 * Every public entry point in `index.ts` is a thin wrapper: acquire a
 * `RawInput` from its source, then call this. Consumers own persistence so the
 * shared pipeline stays reusable outside Capacitor/SQLite.
 */
export async function runImportPipeline(
	input: RawInput,
	options: ImportPipelineOptions = {},
	onProgress?: ProgressCallback,
): Promise<BookPayload> {
	const parser = await pickParser(input, options);
	return parser.parse(input, onProgress, options);
}
