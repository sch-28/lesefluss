import { getBook } from "../db/queries/books";
import type { Book } from "../db/schema";
import { forgetOriginalUpload } from "../sync/original-upload";
import { dropReservation, getSyncedFiles, stopSyncingFile } from "../sync/synced-files";
import { fingerprintRemoteFile } from "./remote-file";
import { storageSourceFor } from "./storage-import";
import { hasStoragePlace, type StorageReach, storageFileOf } from "./streamed-book";

/**
 * Where a book's file is kept for the account: Lesefluss storage (a synced
 * copy), the user's own storage (reachable here or not), or only this
 * device. Null for a book with no file anywhere it can be read from.
 */
export type FileLocation = "lesefluss" | "your-storage" | "not-connected" | "device" | null;

export function fileLocationOf({
	book,
	isSynced,
	reach,
}: {
	book: Pick<Book, "filePath">;
	/** The account holds a synced copy (or one is on its way there). */
	isSynced: boolean;
	reach: StorageReach;
}): FileLocation {
	if (isSynced) return "lesefluss";
	if (reach === "here" || reach === "checking") return "your-storage";
	if (reach === "not-here") return "not-connected";
	return book.filePath ? "device" : null;
}

export type MoveOutcome = "moved" | "different" | "gone";

/**
 * Lesefluss storage to your storage: the file in the user's storage is read
 * whole and its fingerprint must be the book's before the synced copy is
 * removed; otherwise nothing changes. The user's storage is only read.
 */
export async function moveToYourStorage(
	bookId: string,
	{
		signal,
		onBytes,
	}: { signal?: AbortSignal; onBytes?: (read: number, total: number) => void } = {},
): Promise<MoveOutcome> {
	const book = await getBook(bookId);
	if (!book || !hasStoragePlace(book) || !book.sourceSha256) return "gone";
	const source = await storageSourceFor(book.sourceConnectorId ?? "");
	const { sha256 } = await fingerprintRemoteFile(source, storageFileOf(source, book), {
		signal,
		onBytes,
	});
	if (sha256 !== book.sourceSha256) return "different";
	if (signal?.aborted) throw new Error("CANCELLED");
	await forgetOriginalUpload(book.id);
	await stopSyncingFile(book.sourceSha256);
	return "moved";
}

/**
 * Your storage chosen while the copy is still on its way to Lesefluss storage:
 * the upload stops and its reservation goes. Should the file have reached the
 * server meanwhile, nothing is removed ("stored"): only moveToYourStorage may
 * remove a stored copy, after its check.
 */
export async function stopBeforeStored(
	bookId: string,
	sha256: string,
): Promise<"stopped" | "stored"> {
	await forgetOriginalUpload(bookId);
	const listed = await getSyncedFiles();
	if (listed.files.some((file) => file.sha256 === sha256)) return "stored";
	return (await dropReservation(sha256)) === "stored" ? "stored" : "stopped";
}
