import { Capacitor } from "@capacitor/core";
import type { ImportImage } from "@lesefluss/book-import";
import { loadOriginalImages } from "@lesefluss/book-import/parsers/original-images";
import { BLOB_IMAGE_LIMITS } from "@lesefluss/book-import/utils/image-analysis";
import { log } from "../../utils/log";
import { isStoringBlobs } from "../blobs";
import { prepareImageOffThread } from "../book-import/image-prepare";
import { readOriginalFile } from "../book-import/sources/read-file";
import { isStoringImages, storeBookImages } from "../book-import/store-images";
import type { Book, ImageAnchor } from "../db/schema";
import { errorMessage, reportEvent } from "../telemetry";

/** Books repaired (or found not repairable) since the app started. Images that
 *  were skipped at import on purpose would otherwise cost a zip read per open. */
const attempted = new Set<string>();

const SHA256 = /^[0-9a-f]{64}$/;

export function missingImageKeys(
	anchors: readonly ImageAnchor[],
	storedKeys: readonly string[],
): string[] {
	const stored = new Set(storedKeys);
	// A sha256 key names a stored blob, not a file in the archive.
	return [...new Set(anchors.map((a) => a.key))].filter(
		(key) => !stored.has(key) && !SHA256.test(key),
	);
}

/**
 * Write the image rows a book is missing, from its original file on disk, read
 * in the format the book was imported from. The
 * rows are normally written in the background right after import; an app
 * killed mid-write leaves anchors without rows. Nothing happens on the web
 * build (no original file), for books without one, or twice per session.
 * A book-format book is repaired under the blob store's limits, so an image
 * its import left out as too large stays out.
 */
export async function repairMissingImages(
	book: Pick<Book, "id" | "filePath" | "fileFormat">,
	anchors: readonly ImageAnchor[],
	storedKeys: readonly string[],
	bookFormat = false,
): Promise<void> {
	if (!Capacitor.isNativePlatform() || !book.filePath || attempted.has(book.id)) return;
	// Rows still landing from the import are not missing; the reader refreshes
	// as they arrive, and a repair now would read the whole file back for nothing.
	if (isStoringImages(book.id) || isStoringBlobs(book.id)) return;
	const missing = missingImageKeys(anchors, storedKeys);
	if (missing.length === 0) return;
	attempted.add(book.id);
	let images: ImportImage[] | null;
	try {
		const bytes = await readOriginalFile(book.filePath);
		images = await loadOriginalImages(
			book.fileFormat,
			bytes,
			missing,
			prepareImageOffThread,
			bookFormat ? BLOB_IMAGE_LIMITS : undefined,
		);
	} catch (err) {
		log.warn("book-import", `image repair failed for ${book.id}:`, err);
		reportEvent("book_images_repair_error", { message: errorMessage(err) });
		return;
	}
	if (!images) return;
	const written = await storeBookImages(book.id, images, "book_images_repair_error");
	log("book-import", `repaired ${written}/${missing.length} missing images for ${book.id}`);
}
