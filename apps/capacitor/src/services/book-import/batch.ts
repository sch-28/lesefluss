/**
 * Folder-scan side of the import subsystem: what to do with one `ScannedFile`.
 *
 * Both entry points read the file, use it, and drop it. A scan holds hundreds
 * of `ScannedFile` handles, which are cheap; the bytes behind one are not, so
 * callers run these strictly one at a time.
 */

import type { BookProbe } from "@lesefluss/book-import";
import { probeBookMetadata } from "@lesefluss/book-import";
import { findBookCopy, findPageBookBySource } from "../db/queries/page-books";
import type { Book } from "../db/schema";
import { sha256OfBytes } from "../originals";
import { parseAndCommit, pipelineOptions } from "./pipeline";
import { readScannedFile, type ScannedFile } from "./sources/folder-scan";

export type ScannedProbe = {
	probe: BookProbe;
	sha256: string;
	/** The live book that already has this file. */
	libraryBook: Book | null;
};

/**
 * Title, author, and cover for a review screen, and the file's fingerprint with
 * the live book that already has it, if any, as the single-file import checks.
 *
 * Throws `FILE_TOO_LARGE` or `FILE_READ_FAILED` if the bytes cannot be read;
 * only the probe itself is total, degrading an unreadable book to its filename.
 */
export async function probeScannedFile(file: ScannedFile): Promise<ScannedProbe> {
	const input = await readScannedFile(file);
	// Before the probe: pdf.js may take the buffer over.
	const sha256 = await sha256OfBytes(input.bytes);
	const probe = await probeBookMetadata(input, pipelineOptions);
	const libraryBook = (await findBookCopy(sha256)) ?? (await findPageBookBySource(sha256));
	return { probe, sha256, libraryBook };
}

/**
 * Parse and write one scanned file. No Add book page: a batch commits what the
 * reader selected, and they can edit any of it from the book detail page after.
 */
export async function importScannedFile(file: ScannedFile): Promise<Book> {
	return parseAndCommit(await readScannedFile(file));
}
