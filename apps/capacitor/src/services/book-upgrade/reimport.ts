import {
	BOOK_FORMAT_IMPORTER_VERSION,
	type BookPayload,
	IMPORTER_VERSION,
	importTokenizerVersion,
	utf8ByteLength,
} from "@lesefluss/book-import";
import {
	hasWords,
	revisionContentHash,
	serializeBookMarkup,
	type TokenizerVersion,
	tokenizerVersionOf,
	WordIndex,
} from "@lesefluss/core";
import { log } from "../../utils/log";
import { storeBookBlobs } from "../blobs";
import { toBlobImages } from "../book-import/commit";
import { storeBookImages } from "../book-import/store-images";
import { queries } from "../db/queries";
import { importedWordColumns } from "../db/queries/books";
import type { Book } from "../db/schema";
import { alignOffThread } from "../sync/align-off-thread";
import { errorMessage, reportEvent } from "../telemetry";
import { type ReviseResult, reviseBook } from "./revise";
import { reparseOriginal } from "./triggers";

export type ReimportStage = "reading" | "matching" | "saving";

export type ReimportRefusal =
	| Exclude<ReviseResult, { ok: true }>["reason"]
	| "no-original"
	| "too-different"
	| "unreadable";

export type ReimportResult =
	| { ok: true; wordsBefore: number; wordsAfter: number }
	| { ok: false; reason: ReimportRefusal };

export type ReimportOptions = {
	onStage?: (stage: ReimportStage) => void;
	/** The tokenizer the new text is counted with; a new import's of the same payload, unless a test moves it on. */
	tokenizerVersion?: TokenizerVersion;
};

/** Whether this device may offer Upgrade book: the owner's book with its original kept here. */
export function canReimport(
	book: Pick<Book, "isCopy" | "filePath" | "fileFormat" | "deleted" | "positionUnit">,
): boolean {
	// A fixed-layout EPUB of pictures is a page book: it has no words to align.
	return (
		!book.isCopy && !book.deleted && !!book.filePath && book.fileFormat === "epub" && hasWords(book)
	);
}

/**
 * Upgrade book: the kept original imported again with the current importer,
 * as the book's next revision. The stored words are aligned to the new ones,
 * and every anchor moves through that map; a text the aligner cannot match
 * is refused and nothing changes.
 */
export async function reimportBook(
	bookId: string,
	options: ReimportOptions = {},
): Promise<ReimportResult> {
	const { onStage } = options;
	const book = await queries.getBook(bookId);
	if (!book || book.deleted) return { ok: false, reason: "unknown" };
	if (book.isCopy) return { ok: false, reason: "not-owner" };
	if (!book.filePath) return { ok: false, reason: "no-original" };

	onStage?.("reading");
	let payload: BookPayload;
	try {
		payload = await reparseOriginal(book.filePath, bookId);
	} catch (err) {
		log.warn("book-upgrade", `re-reading the original of ${bookId} failed:`, err);
		reportEvent("book_reimport_error", { message: errorMessage(err) });
		return { ok: false, reason: "unreadable" };
	}

	onStage?.("matching");
	const stored = await queries.getBookContent(bookId);
	if (!stored) return { ok: false, reason: "unknown" };
	const fromVersion = tokenizerVersionOf(book.tokenizerVersion);
	const toVersion = options.tokenizerVersion ?? importTokenizerVersion(payload);
	const aligned = await alignOffThread(
		{ text: stored.content, tokenizerVersion: fromVersion },
		{ text: payload.content, tokenizerVersion: toVersion },
	);
	report("matched", aligned.ok ? "aligned" : aligned.reason, aligned.stats.sharedFraction);
	if (!aligned.ok) return { ok: false, reason: "too-different" };

	onStage?.("saving");
	const wi = WordIndex.build(payload.content, toVersion);
	const blobImages = await toBlobImages(payload);
	const parsed = blobImages?.payload ?? payload;
	const columns = importedWordColumns(wi, parsed.chapters, parsed.linkRanges);
	const result = await reviseBook({
		bookId,
		fromRev: book.contentRev,
		content: parsed.content,
		markup: parsed.markup ? serializeBookMarkup(parsed.markup) : null,
		chapters: columns.chapters,
		linkRanges: columns.linkRanges,
		tokenizerVersion: toVersion,
		wordCount: wi.wordCount,
		size: utf8ByteLength(parsed.content),
		contentHash: revisionContentHash(parsed.content, toVersion),
		runs: aligned.runs,
		keepsText: parsed.content === stored.content && toVersion === fromVersion,
		importerVersion: parsed.markup ? BOOK_FORMAT_IMPORTER_VERSION : IMPORTER_VERSION,
	});
	report("revised", result.ok ? "revised" : result.reason, aligned.stats.sharedFraction);
	if (!result.ok) return result;

	const images = payload.images ?? [];
	if (blobImages) void storeBookBlobs(bookId, blobImages.blobs, blobImages.store);
	else if (images.length > 0) void storeBookImages(bookId, images, "book_images_upgrade_error");
	await queries.updateBook(
		bookId,
		{ upgradeImporterVersion: BOOK_FORMAT_IMPORTER_VERSION },
		Date.now(),
		{ isDeviceLocal: true },
	);
	return { ok: true, wordsBefore: book.wordCount, wordsAfter: wi.wordCount };
}

/** Counts only: no text or title leaves the device. */
function report(step: "matched" | "revised", outcome: string, shared: number): void {
	reportEvent("book_reimport", {
		extra: { step, outcome, shared: Math.round(shared * 100) / 100 },
	});
}
