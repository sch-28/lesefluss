import { POSITIONS_PER_PAGE } from "@lesefluss/core";
import { bookKeys, collectionKeys } from "../db/hooks/query-keys";
import { getBook } from "../db/queries/books";
import { addBooksToCollection, getCollectionIdsForBook } from "../db/queries/collections";
import {
	type AttachedFile,
	adoptPageBookFile,
	attachPageBookFile,
	carryPageBookInto,
	findBookCopy,
	findPageBookBySource,
	type PageBookPair,
} from "../db/queries/page-books";
import type { Book } from "../db/schema";
import {
	adoptPart,
	type KeptOriginal,
	keepOriginal,
	platformBackend,
	releaseOriginal,
	sha256OfBytes,
} from "../originals";
import { freeBytes } from "../originals/stream";
import { queryClient } from "../query-client";
import { isSavingOriginal, removeBook } from "./commit";
import type { PickedFile } from "./sources/file-picker";
import { assertCanStore, isCbr, routeOf } from "./sources/plan-import";
import { cbrConverter, parsePickedFile, type Store } from "./stored";
import type { StagedImport } from "./types";

/** Runs after a file landed on a page book, before its pages show; a format that must be prepared adds itself here. */
export const originalAttachedPreparers: Array<(book: Book) => Promise<void>> = [];

async function afterOriginalAttached(id: string): Promise<void> {
	const book = await getBook(id);
	if (book) for (const prepare of originalAttachedPreparers) await prepare(book);
	// Not the book's own query: the open reader keeps its row and only gains the file.
	void queryClient.invalidateQueries({ queryKey: bookKeys.filePath(id), exact: true });
	void queryClient.invalidateQueries({ queryKey: bookKeys.all, exact: true });
}

/** The fingerprint of the file the user picked, as the import holds it. */
async function sourceShaOf(staged: StagedImport): Promise<string | null> {
	if (staged.stored) return staged.stored.sourceSha256 ?? staged.stored.sha256;
	const bytes = staged.payload.original?.bytes;
	return bytes ? sha256OfBytes(bytes) : null;
}

/** The synced page book this import is the file of, or null when it is a book of its own. */
export async function findPageBookForImport(staged: StagedImport): Promise<Book | null> {
	if (!staged.payload.pageCount || !platformBackend()) return null;
	const sha = await sourceShaOf(staged);
	if (!sha) return null;
	const book = await findPageBookBySource(sha);
	return book && !isSavingOriginal(book.id) ? book : null;
}

/** The book that already has this import's file, so adding it makes a second copy (LESE-300, LESE-310). */
export async function findCopyForImport(staged: StagedImport): Promise<Book | null> {
	const sha = await sourceShaOf(staged);
	return sha ? findBookCopy(sha) : null;
}

export type AttachOutcome = "attached" | "different" | "gone";

async function attachKept(
	book: Book,
	kept: KeptOriginal & { done: () => void },
	format: string,
	land: (file: AttachedFile) => Promise<boolean> = async (file) =>
		!!book.sourceSha256 && attachPageBookFile(book.id, file, book.sourceSha256),
): Promise<AttachOutcome> {
	try {
		const file: AttachedFile = { filePath: kept.filePath, sha256: kept.sha256, format };
		if (await land(file)) return "attached";
	} finally {
		kept.done();
	}
	// Kept for any live book that names this path, this one included.
	await releaseOriginal(kept.filePath, null).catch(() => {});
	return "gone";
}

/** Attach an import's file to the page book it matched instead of adding a copy. */
export async function attachImportToPageBook(
	book: Book,
	staged: StagedImport,
): Promise<AttachOutcome> {
	const sha = await sourceShaOf(staged);
	if (!sha || sha !== book.sourceSha256) return "different";
	if (staged.stored) {
		// The import's cleanup releases the stored file only while no live book names it.
		const ok = await attachPageBookFile(book.id, staged.stored, sha);
		if (ok) await afterOriginalAttached(book.id);
		return ok ? "attached" : "gone";
	}
	const original = staged.payload.original;
	const backend = platformBackend();
	if (!original || !backend) return "gone";
	const kept = await keepOriginal(original.bytes, original.extension, backend);
	const outcome = await attachKept(book, kept, original.extension);
	if (outcome === "attached") await afterOriginalAttached(book.id);
	return outcome;
}

export type AddFileOptions = { signal?: AbortSignal; onProgress?: (pct: number) => void };

/**
 * "Add the file" on a page book without one: the picked file is attached only
 * when its fingerprint is the book's, or, for a book without a fingerprint,
 * when it parses to the book's page count and format. A different file changes
 * nothing and leaves nothing behind. Throws `CANCELLED`, `PAGE_FILES_UNSUPPORTED`,
 * `STORAGE_FULL`, `CBR_FILE_ANDROID_ONLY`, an import's parse error or a copy or
 * conversion failure.
 */
export async function addFileToPageBook(
	book: Book,
	picked: PickedFile,
	{ signal, onProgress }: AddFileOptions = {},
): Promise<AttachOutcome> {
	const source = book.sourceSha256;
	const backend = platformBackend();
	if (!backend) throw new Error("PAGE_FILES_UNSUPPORTED");
	if (!source) return adoptUnfingerprinted(book, picked, { signal, onProgress });
	const format = book.originalFormat ?? book.fileFormat;
	let store: Store | null;
	try {
		if (isCbr(picked)) {
			// A CBR only ever became a CBZ book; converting one for any other is wasted work.
			if (format !== "cbz") return "different";
			store = cbrConverter(picked);
		} else {
			store =
				routeOf(picked).kind === "stored"
					? (into, options) => picked.copyInto(into, options)
					: null;
		}
	} catch (err) {
		// Not the import's convert-to-CBZ hint: a CBZ of its own never has this book's fingerprint.
		if (err instanceof Error && err.message === "CBR_UNSUPPORTED")
			throw new Error("CBR_FILE_ANDROID_ONLY");
		// Too large for any import, so it cannot be the file this book was made from.
		return "different";
	}
	let kept: KeptOriginal & { done: () => void };
	if (!store) {
		const bytes = await picked.readWhole();
		if (signal?.aborted) throw new Error("CANCELLED");
		if ((await sha256OfBytes(bytes)) !== source) return "different";
		kept = await keepOriginal(bytes, format, backend);
	} else {
		assertCanStore(picked.size, { hasStore: true, freeBytes: await freeBytes() });
		const part = await store(backend, {
			signal,
			onBytes: (copied) => onProgress?.(Math.round((copied / picked.size) * 100)),
		}).catch((err: unknown) => {
			if (err instanceof Error && err.message === "FILE_TOO_LARGE") return null;
			throw err;
		});
		if (!part) return "different";
		const partSource = "sourceSha256" in part ? part.sourceSha256 : part.sha256;
		if (signal?.aborted || partSource !== source) {
			await part.discard().catch(() => {});
			if (signal?.aborted) throw new Error("CANCELLED");
			return "different";
		}
		kept = await adoptPart(part, format, backend);
	}
	return attachOriginalToPageBook(book, kept, format);
}

/** A pulled row knows no format of its own: it says `txt` until its file lands. */
function knownFormatOf(book: Book): string | null {
	return book.originalFormat ?? (book.fileFormat === "txt" ? null : book.fileFormat);
}

/**
 * A page book an import cut short left without its fingerprint (before LESE-305
 * the file and its hash landed after the row). No hash can prove a file is it,
 * so the picked file must parse to the book's page count and format; it then
 * becomes the book's file and its hash the fingerprint, which syncs set-once.
 */
async function adoptUnfingerprinted(
	book: Book,
	picked: PickedFile,
	options: AddFileOptions,
): Promise<AttachOutcome> {
	let staged: StagedImport;
	try {
		staged = await parsePickedFile(picked, options);
	} catch (err) {
		if (err instanceof Error && err.message === "CBR_UNSUPPORTED")
			throw new Error("CBR_FILE_ANDROID_ONLY");
		throw err;
	}
	try {
		const { pageCount, fileFormat, original } = staged.payload;
		const format = knownFormatOf(book);
		const sha = await sourceShaOf(staged);
		if (
			!sha ||
			!pageCount ||
			pageCount * POSITIONS_PER_PAGE !== book.wordCount ||
			(format !== null && format !== fileFormat)
		)
			return "different";
		const land = (file: AttachedFile) => adoptPageBookFile(book.id, file, sha);
		let outcome: AttachOutcome;
		if (staged.stored) {
			// The import's cleanup below releases the stored file only while no live book names it.
			outcome = (await land(staged.stored)) ? "attached" : "gone";
		} else {
			const backend = platformBackend();
			if (!original || !backend) return "gone";
			const kept = await keepOriginal(original.bytes, original.extension, backend);
			outcome = await attachKept(book, kept, original.extension, land);
		}
		if (outcome === "attached") await afterOriginalAttached(book.id);
		return outcome;
	} finally {
		staged.cleanup?.();
	}
}

/**
 * A file already proven to be `book`'s, held under its hash name, lands on the
 * book only while it still has none; otherwise it is released.
 */
export async function attachOriginalToPageBook(
	book: Book,
	kept: KeptOriginal & { done: () => void },
	format: string,
): Promise<AttachOutcome> {
	const outcome = await attachKept(book, kept, format);
	if (outcome === "attached") await afterOriginalAttached(book.id);
	return outcome;
}

/**
 * "Keep one": `drop`'s place, bookmarks, drawings, highlights, collections and file move to `keep`, then
 * `drop` is removed. False, with both books kept (`keep` may have gained the place), when the
 * pair no longer qualifies (a newer place landed, a book was deleted).
 */
export async function mergePageBooks({ keep, drop }: PageBookPair): Promise<boolean> {
	const before = await getBook(drop.id);
	if (!before || !(await carryPageBookInto(keep.id, drop.id))) return false;
	// A place that reached `drop` after the carry read it would go down with it.
	const after = await getBook(drop.id);
	const merged = after?.updatedAt === before.updatedAt;
	if (merged) {
		// Here only, not in the carry a pull runs: the memberships sync as rows of their own.
		for (const collectionId of await getCollectionIdsForBook(drop.id))
			await addBooksToCollection(collectionId, [keep.id]);
		await removeBook(after, keep.id);
		void queryClient.invalidateQueries({ queryKey: collectionKeys.all });
	}
	for (const queryKey of [
		bookKeys.all,
		bookKeys.detail(keep.id),
		bookKeys.bookmarks(keep.id),
		bookKeys.highlights(keep.id),
	])
		void queryClient.invalidateQueries({ queryKey, exact: true });
	return merged;
}
