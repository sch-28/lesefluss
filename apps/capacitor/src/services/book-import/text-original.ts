import { bookKeys } from "../db/hooks/query-keys";
import { getBook } from "../db/queries/books";
import { type KeptOriginal, keepOriginal, platformBackend, releaseOriginal } from "../originals";
import type { OriginalsBackend } from "../originals/paths";
import { queryClient } from "../query-client";
import { recordOriginal } from "./commit";
import type { AttachOutcome } from "./page-book-link";
import type { PickedFile } from "./sources/file-picker";

/**
 * A text book's original, fetched from Lesefluss cloud or the user's storage,
 * becomes the book's kept original when it is the file the book was imported
 * from. Its text stays as it is: Upgrade book is what reads the original.
 */
export async function landTextOriginal(
	bookId: string,
	kept: KeptOriginal & { done: () => void },
	format: string,
	backend: OriginalsBackend,
): Promise<AttachOutcome> {
	let outcome: AttachOutcome = "gone";
	try {
		const book = await getBook(bookId);
		if (book && !book.deleted && book.filePath) outcome = "attached";
		else if (book && !book.deleted && book.sourceSha256 !== kept.sha256) outcome = "different";
		else if (book && !book.deleted) {
			const stored = { filePath: kept.filePath, sha256: kept.sha256, format };
			// A synced book's format is "txt"; its pages are offered for a "pdf".
			if (await recordOriginal(bookId, stored, format === "pdf" ? "pdf" : undefined)) {
				void queryClient.invalidateQueries({ queryKey: bookKeys.detail(bookId), exact: true });
				return "attached";
			}
		}
	} finally {
		kept.done();
	}
	// Kept for any live book that names this path.
	await releaseOriginal(kept.filePath, null, backend).catch(() => {});
	return outcome;
}

/** `landTextOriginal` for a file downloaded whole; a text book's original is small enough to hold. */
export async function addTextOriginal(
	bookId: string,
	picked: PickedFile,
	format: string,
	signal?: AbortSignal,
): Promise<AttachOutcome> {
	const backend = platformBackend();
	if (!backend) throw new Error("PAGE_FILES_UNSUPPORTED");
	const bytes = await picked.readWhole();
	if (signal?.aborted) throw new Error("CANCELLED");
	return landTextOriginal(bookId, await keepOriginal(bytes, format, backend), format, backend);
}
