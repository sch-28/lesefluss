import { loadOriginalImages } from "@lesefluss/book-import/parsers/original-images";
import { BLOB_IMAGE_LIMITS } from "@lesefluss/book-import/utils/image-analysis";
import { log } from "../../utils/log";
import { blobBackend, hashImages, isStoringBlobs, storeBookBlobs } from "../blobs";
import { prepareImageOffThread } from "../book-import/image-prepare";
import { parse } from "../book-import/pipeline";
import { readOriginalFile } from "../book-import/sources/read-file";
import { isStoringImages, storeBookImages } from "../book-import/store-images";
import type { Book, ImageAnchor } from "../db/schema";
import { errorMessage, reportEvent } from "../telemetry";
import { idle } from "./triggers";

/** Books repaired (or found not repairable) since the app started. Images that
 *  were skipped at import on purpose would otherwise cost a zip read per open. */
const attempted = new Set<string>();

/** A sha256 key names a stored blob, not a file in the archive. */
const isBlobKey = (key: string) => /^[0-9a-f]{64}$/.test(key);

export function missingImageKeys(
	anchors: readonly ImageAnchor[],
	storedKeys: readonly string[],
): string[] {
	const stored = new Set(storedKeys);
	return [...new Set(anchors.map((a) => a.key))].filter((key) => !stored.has(key));
}

/**
 * Write the image rows a book is missing, from its original file on disk, read
 * in the format the book was imported from. The
 * rows are normally written in the background right after import; an app
 * closed mid-write leaves anchors without rows. Nothing happens for books
 * without their file on this device, or twice per session.
 * A book-format book is repaired under the blob store's limits, so an image
 * its import left out as too large stays out.
 */
export async function repairMissingImages(
	book: Pick<Book, "id" | "filePath" | "fileFormat" | "source">,
	anchors: readonly ImageAnchor[],
	storedKeys: readonly string[],
	bookFormat = false,
): Promise<void> {
	if (!book.filePath || attempted.has(book.id)) return;
	// Rows still landing from the import are not missing; the reader refreshes
	// as they arrive, and a repair now would read the whole file back for nothing.
	if (isStoringImages(book.id) || isStoringBlobs(book.id)) return;
	const missing = missingImageKeys(anchors, storedKeys);
	if (missing.length === 0) return;
	attempted.add(book.id);
	try {
		const bytes = await readOriginalFile(book.filePath);
		const written =
			(await repairBlobs(book, bytes, missing.filter(isBlobKey))) +
			(await repairRows(
				book,
				bytes,
				missing.filter((key) => !isBlobKey(key)),
				bookFormat,
			));
		log("book-import", `repaired ${written}/${missing.length} missing images for ${book.id}`);
	} catch (err) {
		log.warn("book-import", `image repair failed for ${book.id}:`, err);
		reportEvent("book_images_repair_error", { message: errorMessage(err) });
	}
}

type RepairedBook = Pick<Book, "id" | "filePath" | "fileFormat" | "source">;

async function repairRows(
	book: RepairedBook,
	bytes: ArrayBuffer,
	keys: readonly string[],
	bookFormat: boolean,
): Promise<number> {
	if (keys.length === 0) return 0;
	const images = await loadOriginalImages(
		book.fileFormat,
		bytes,
		keys,
		prepareImageOffThread,
		bookFormat ? BLOB_IMAGE_LIMITS : undefined,
	);
	return images ? storeBookImages(book.id, images, "book_images_repair_error") : 0;
}

/**
 * A blob's key is its content's hash and says nothing of where the image lies in the file, so
 * the file is parsed as at import and the images that hash to a missing key are kept.
 */
async function repairBlobs(
	book: RepairedBook,
	bytes: ArrayBuffer,
	keys: readonly string[],
): Promise<number> {
	const store = blobBackend();
	if (keys.length === 0 || !store) return 0;
	await idle();
	const { payload } = await parse(
		{ kind: "bytes", bytes, fileName: book.filePath ?? book.id },
		{ source: book.source },
	);
	const { blobs } = await hashImages(payload.images ?? []);
	const wanted = new Set(keys);
	return storeBookBlobs(
		book.id,
		blobs.filter((blob) => wanted.has(blob.sha256)),
		store,
	);
}
