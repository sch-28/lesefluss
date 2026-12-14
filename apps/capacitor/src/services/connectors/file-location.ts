import { getBook } from "../db/queries/books";
import type { Book } from "../db/schema";
import { isPageBook } from "../page-books";
import { forgetOriginalUpload } from "../sync/original-upload";
import { dropReservation, getSyncedFiles, stopSyncingFile } from "../sync/synced-files";
import { fingerprintRemoteFile } from "./remote-file";
import { storageSourceFor } from "./storage-import";
import { hasStoragePlace, storageFileOf } from "./streamed-book";

/**
 * A book whose original file is the user's to place: Book details shows where
 * it is stored and offers Move. A page book's pages are its file, so every own
 * page book has one somewhere; text books join with LESE-397.6.
 */
export function hasOwnFile(book: Pick<Book, "positionUnit" | "isCopy" | "deleted">): boolean {
	return isPageBook(book) && !book.isCopy && !book.deleted;
}

/** Where a book's file is kept for the account; Lesefluss cloud wins over a place it also has. */
export type StoredPlace =
	| { kind: "device" }
	| { kind: "cloud" }
	| { kind: "storage"; connectionId: string }
	/** Neither here, in Lesefluss cloud nor in a connection: the device that imported it holds it. */
	| { kind: "elsewhere" };

export function storedPlaceOf({
	book,
	isInCloud,
	placeConnectionId,
}: {
	book: Pick<Book, "filePath">;
	isInCloud: boolean;
	placeConnectionId: string | null;
}): StoredPlace {
	if (isInCloud) return { kind: "cloud" };
	if (placeConnectionId) return { kind: "storage", connectionId: placeConnectionId };
	return book.filePath ? { kind: "device" } : { kind: "elsewhere" };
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
