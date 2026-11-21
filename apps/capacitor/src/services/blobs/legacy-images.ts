import { base64ToArrayBuffer } from "@lesefluss/book-import";
import { log } from "../../utils/log";
import { isStoringImages, patchCachedAnchors } from "../book-import/store-images";
import { bookKeys } from "../db/hooks/query-keys";
import { queries } from "../db/queries";
import { hold, serialized } from "../originals/locks";
import { type OriginalsBackend as BlobBackend, sha256OfBytes } from "../originals/paths";
import { queryClient } from "../query-client";
import { errorMessage, reportEvent } from "../telemetry";

/**
 * Old key to blob of each image moved in this run. A reader opened before its
 * book moved still asks by the old key; this answers it once the row is gone.
 */
const moved = new Map<string, Map<string, string>>();

export function movedImageSha(bookId: string, key: string): string | undefined {
	return moved.get(bookId)?.get(key);
}

export type MoveLegacyImagesOptions = {
	signal?: AbortSignal;
	/** Waits before each image, so the move only runs while the app is idle. */
	pause?: () => Promise<void>;
};

const idle = () =>
	new Promise<void>((resolve) => {
		if (typeof requestIdleCallback === "function")
			requestIdleCallback(() => resolve(), { timeout: 2000 });
		else setTimeout(resolve, 0);
	});

/**
 * Move every book's `book_images` rows into the blob store, one image per idle
 * slot. Each image is copied and verified before its row is dropped, and every
 * step is safe to repeat, so a run cut short anywhere is finished by the next.
 */
export async function moveLegacyImages(
	store: BlobBackend,
	{ signal, pause = idle }: MoveLegacyImagesOptions = {},
): Promise<{ books: number; images: number; failed: number }> {
	const result = { books: 0, images: 0, failed: 0 };
	for (const bookId of await queries.getLegacyImageBookIds()) {
		if (signal?.aborted) break;
		if (isStoringImages(bookId)) continue;
		try {
			const count = await moveBook(bookId, store, pause, signal);
			if (count) {
				result.books++;
				result.images += count;
			}
		} catch (err) {
			result.failed++;
			log.warn("blobs", `book_images_move_error for ${bookId}:`, err);
			reportEvent("book_images_move_error", { message: errorMessage(err) });
		}
	}
	return result;
}

async function moveBook(
	bookId: string,
	store: BlobBackend,
	pause: () => Promise<void>,
	signal: AbortSignal | undefined,
): Promise<number> {
	const shaOf = new Map<string, string>();
	for (const key of await queries.getBookImageKeys(bookId)) {
		await pause();
		if (signal?.aborted) return 0;
		const image = await queries.getBookImage(bookId, key);
		if (!image) continue;
		const { data, key: _key, ...row } = image;
		const bytes = base64ToArrayBuffer(data);
		const sha256 = await sha256OfBytes(bytes);
		const done = hold(sha256);
		try {
			await serialized(sha256, () => writeVerified(store, sha256, bytes));
			// The book was deleted meanwhile; the sweep takes the file.
			if (!(await queries.addBookBlob({ ...row, sha256 }))) return 0;
		} finally {
			done();
		}
		shaOf.set(key, sha256);
	}
	if (!shaOf.size) return 0;

	const known = moved.get(bookId) ?? new Map<string, string>();
	for (const [key, sha] of shaOf) known.set(key, sha);
	moved.set(bookId, known);
	const refresh = () => queryClient.invalidateQueries({ queryKey: bookKeys.images(bookId) });
	// The list holds both keys now, so an open reader matches its anchors before and after the rekey.
	await refresh();
	const anchors = await queries.rekeyImageAnchors(bookId, shaOf);
	if (anchors !== null) patchCachedAnchors(bookId, anchors);
	for (const key of shaOf.keys()) await queries.deleteBookImage(bookId, key);
	await refresh();
	return shaOf.size;
}

async function writeVerified(store: BlobBackend, sha256: string, bytes: ArrayBuffer) {
	if (!(await store.has(sha256)) || !(await verifies(store, sha256))) {
		await store.write(sha256, bytes);
		if (!(await verifies(store, sha256))) throw new Error(`blob ${sha256} did not verify`);
	}
}

async function verifies(store: BlobBackend, sha256: string): Promise<boolean> {
	return (await sha256OfBytes(await store.read(sha256))) === sha256;
}
