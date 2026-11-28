import {
	BOOK_FORMAT_IMPORTER_VERSION,
	type BookPayload,
	blobToRawInput,
	IMPORTER_VERSION,
	runImportPipeline,
	utf8ByteLength,
} from "@lesefluss/book-import";
import { hasWords, type TokenizerVersion, tokenizerVersionOf, WordIndex } from "@lesefluss/core";
import { log } from "../../utils/log";
import { isSavingOriginal } from "../book-import/commit";
import { importOptions } from "../book-import/pipeline";
import { readOriginalFile } from "../book-import/sources/read-file";
import type { StoredOriginal } from "../book-import/types";
import { queries } from "../db/queries";
import type { Book } from "../db/schema";
import { canKeepOriginals, compareEdition } from "../originals";
import { errorMessage, reportEvent } from "../telemetry";
import { matchOriginal, type OriginalMatch } from "./match";
import {
	markUpgraded,
	reportUpgrade,
	runUpgradePipeline,
	UPGRADE_STEPS,
	type UpgradeResult,
} from "./pipeline";
import type { StoredBookContent } from "./steps";

export type UpgradeTarget = { book: Book; match: Extract<OriginalMatch, { ok: true }> };

function normalizeTitle(title: string): string {
	return title
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]+/gu, " ")
		.trim();
}

async function storedText(book: Book): Promise<StoredBookContent | null> {
	const stored = await queries.getBookContent(book.id);
	const wordIndex = stored && (await queries.loadBookWordIndex(book.id));
	if (!stored || !wordIndex) return null;
	return { ...stored, tokenizerVersion: tokenizerVersionOf(book.tokenizerVersion), wordIndex };
}

/**
 * The library book a re-imported file is the original of, if any: a book
 * without an original on this device whose text the file's text matches,
 * byte for byte or within the aligner's thresholds. Only a book of the same
 * size (legacy rows: word count) or the same title is aligned, so a re-import
 * does not align against the whole library. Where no original can be kept
 * (web without OPFS) there is no file to gain, so a book that already has
 * images is not offered again.
 */
export async function findUpgradeTarget(payload: BookPayload): Promise<UpgradeTarget | null> {
	if (payload.fileFormat !== "epub" || payload.pageCount) return null;
	const keepsOriginals = canKeepOriginals();
	const size = utf8ByteLength(payload.content);
	const title = normalizeTitle(payload.title);
	const wordCounts = new Map<TokenizerVersion, number>();
	const wordCountOf = (version: TokenizerVersion) => {
		let count = wordCounts.get(version);
		if (count === undefined) {
			count = WordIndex.build(payload.content, version).wordCount;
			wordCounts.set(version, count);
		}
		return count;
	};
	const sameSize = (book: Book) =>
		book.size === size ||
		(book.size === 0 &&
			book.wordCount > 0 &&
			book.wordCount === wordCountOf(tokenizerVersionOf(book.tokenizerVersion)));

	const books = (await queries.getBooks()).filter(
		(book) => hasWords(book) && !book.filePath && !isSavingOriginal(book.id),
	);
	// Same-size books first: they are the byte-identical re-imports, which take the fast path.
	const candidates = [
		...books.filter(sameSize),
		...books.filter((book) => !sameSize(book) && normalizeTitle(book.title) === title),
	];
	for (const book of candidates) {
		const stored = await storedText(book);
		if (!stored) continue;
		if (!keepsOriginals && queries.parseImageAnchors(stored.imageAnchors).length > 0) continue;
		if (stored.content !== payload.content && normalizeTitle(book.title) !== title) continue;
		const match = await matchOriginal(stored, payload.content);
		if (match.ok) return { book, match };
		reportUpgrade("reimport", "refused", match, match.reason);
	}
	return null;
}

/** Re-import of a book's original: what `findUpgradeTarget` matched. */
export function upgradeFromReimport(
	target: UpgradeTarget,
	payload: BookPayload,
	options: { awaitBackgroundWork?: boolean; stored?: StoredOriginal } = {},
): Promise<UpgradeResult> {
	return runUpgradePipeline(target.book.id, {
		stored: options.stored,
		payload,
		trigger: "reimport",
		importerVersion: importerVersionOf(payload),
		keepOriginal: true,
		match: target.match,
		awaitBackgroundWork: options.awaitBackgroundWork,
	});
}

/** What the steps can apply: only a book-format payload gives a legacy book its markup. */
function importerVersionOf(payload: Pick<BookPayload, "markup">): number {
	return payload.markup ? BOOK_FORMAT_IMPORTER_VERSION : IMPORTER_VERSION;
}

const attemptedOnOpen = new Set<string>();

/** The re-parse runs on the main thread, so it waits for a gap in reading. */
export function idle(): Promise<void> {
	if (typeof requestIdleCallback !== "function") return Promise.resolve();
	return new Promise((resolve) => requestIdleCallback(() => resolve(), { timeout: 2000 }));
}

/**
 * Whether opening this book should re-parse its kept original: an EPUB whose
 * upgrade ran with an older importer, or never, and that lacks what a step adds.
 */
export function wantsUpgradeOnOpen(
	book: Pick<Book, "id" | "fileFormat" | "filePath" | "upgradeImporterVersion" | "positionUnit">,
	content: Pick<StoredBookContent, "markup" | "imageAnchors">,
): boolean {
	return (
		book.fileFormat === "epub" &&
		hasWords(book) &&
		!!book.filePath &&
		(book.upgradeImporterVersion ?? 0) < BOOK_FORMAT_IMPORTER_VERSION &&
		!isSavingOriginal(book.id) &&
		UPGRADE_STEPS.some((step) => step.wanted(content, "open"))
	);
}

export async function reparseOriginal(filePath: string, bookId: string): Promise<BookPayload> {
	return parseOriginal(await readOriginalFile(filePath), bookId);
}

function parseOriginal(bytes: ArrayBuffer, bookId: string): Promise<BookPayload> {
	return runImportPipeline(
		{ kind: "bytes", bytes, fileName: `${bookId}.epub`, mimeType: "application/epub+zip" },
		importOptions(),
	);
}

/** Parse errors of the moment, not of the file: the book is parsed again in a later session. */
const RETRIED_PARSE_ERRORS = new Set(["IMPORT_TIMEOUT", "EPUB_STYLE_FAILED"]);

/**
 * Opening a book with a kept original: re-parse it and run the pipeline,
 * once per importer version. The re-parse runs the book-format importer, so
 * its outcome is marked with that version even when it brought no markup or
 * the file failed to parse: the next open would parse the same. A file that
 * could not be read or a parse error in RETRIED_PARSE_ERRORS tries again in a
 * later session; an aborted run (the reader closed) on the next open.
 */
export async function upgradeOnOpen(
	book: Pick<Book, "id" | "filePath">,
	signal?: AbortSignal,
): Promise<UpgradeResult | null> {
	if (!book.filePath || attemptedOnOpen.has(book.id)) return null;
	attemptedOnOpen.add(book.id);
	try {
		await idle();
		const bytes = signal?.aborted ? null : await readOriginalFile(book.filePath);
		const payload =
			bytes &&
			(await parseOriginal(bytes, book.id).catch(async (err: unknown) => {
				if (!signal?.aborted && !(err instanceof Error && RETRIED_PARSE_ERRORS.has(err.message))) {
					await markUpgraded(book.id, BOOK_FORMAT_IMPORTER_VERSION);
				}
				throw err;
			}));
		if (!payload || signal?.aborted) {
			attemptedOnOpen.delete(book.id);
			return null;
		}
		const result = await runUpgradePipeline(book.id, {
			payload,
			trigger: "open",
			importerVersion: BOOK_FORMAT_IMPORTER_VERSION,
			keepOriginal: false,
			signal,
		});
		if (result.outcome === "skipped" && result.why === "aborted") attemptedOnOpen.delete(book.id);
		return result;
	} catch (err) {
		log.warn("book-upgrade", `open upgrade failed for ${book.id}:`, err);
		reportEvent("book_upgrade_error", { message: errorMessage(err), extra: { trigger: "open" } });
		return null;
	}
}

const attemptedFromCatalog = new Set<string>();

/**
 * A catalog book already in the library but without its original here:
 * download the EPUB in the background and run the pipeline with it, once
 * per session. A book with an original upgrades from that file on open.
 */
export async function upgradeFromCatalog(
	book: Book,
	download: () => Promise<Blob>,
): Promise<UpgradeResult | null> {
	if (book.filePath || !canKeepOriginals() || attemptedFromCatalog.has(book.id)) return null;
	attemptedFromCatalog.add(book.id);
	try {
		const input = await blobToRawInput(await download(), `${book.id}.epub`);
		if (input.kind === "bytes") {
			const edition = await compareEdition(book, input.bytes);
			if (edition !== "unknown")
				log("book-upgrade", `catalog download of ${book.id}: ${edition} edition`);
		}
		await idle();
		const payload = await runImportPipeline(input, importOptions());
		return await runUpgradePipeline(book.id, {
			payload,
			trigger: "catalog",
			importerVersion: importerVersionOf(payload),
			keepOriginal: true,
			awaitBackgroundWork: true,
		});
	} catch (err) {
		log.warn("book-upgrade", `catalog upgrade failed for ${book.id}:`, err);
		reportEvent("book_upgrade_error", {
			message: errorMessage(err),
			extra: { trigger: "catalog" },
		});
		return null;
	}
}
