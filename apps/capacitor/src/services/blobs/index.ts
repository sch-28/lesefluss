import { Capacitor } from "@capacitor/core";
import { arrayBufferToBase64, base64ToArrayBuffer, type ImportImage } from "@lesefluss/book-import";
import { log } from "../../utils/log";
import { blobsDirectory, hasOpfsApi } from "../db/driver/web/opfs-layout";
import { bookKeys } from "../db/hooks/query-keys";
import { queries } from "../db/queries";
import type { BookBlob } from "../db/schema";
import { hold, isHeld, serialized } from "../originals/locks";
import { dataDirFileStore } from "../originals/native";
import { type FileStore as BlobBackend, sha256OfBytes } from "../originals/paths";
import { opfsFileStore } from "../originals/web";
import { queryClient } from "../query-client";
import { downloadBookBlob } from "../sync/blobs";
import { errorMessage, reportEvent } from "../telemetry";
import { movedImageSha, moveLegacyImages } from "./legacy-images";

export type { BlobBackend };

/** `blobs/<sha256>`: under Directory.Data on native, under `/lesefluss` in OPFS on web. */
export const BLOBS_DIR = "blobs";

const SHA256 = /^[0-9a-f]{64}$/;

let backend: BlobBackend | null | undefined;

/** Null on a web build without OPFS, which keeps images in `book_images` instead. */
export function blobBackend(): BlobBackend | null {
	if (backend === undefined) {
		if (Capacitor.isNativePlatform()) backend = dataDirFileStore(BLOBS_DIR);
		else backend = hasOpfsApi() ? opfsFileStore(blobsDirectory) : null;
	}
	return backend;
}

export type PendingBlob = Omit<BookBlob, "bookId"> & { bytes: ArrayBuffer };

/**
 * Key every image by the sha256 of its bytes, so the same image in two books
 * is stored once. Returns the blobs, one per distinct content, and each
 * import key's hash for the caller to rewrite its anchors with.
 */
export async function hashImages(
	images: readonly ImportImage[],
): Promise<{ blobs: PendingBlob[]; shaOf: Map<string, string> }> {
	const shaOf = new Map<string, string>();
	const blobs = new Map<string, PendingBlob>();
	for (const image of images) {
		const bytes = base64ToArrayBuffer(image.dataUrl.slice(image.dataUrl.indexOf(",") + 1));
		const sha256 = await sha256OfBytes(bytes);
		shaOf.set(image.key, sha256);
		if (!blobs.has(sha256))
			blobs.set(sha256, {
				sha256,
				mime: image.mime,
				width: image.width,
				height: image.height,
				isLineArt: image.isLineArt,
				bytes,
			});
	}
	return { blobs: [...blobs.values()], shaOf };
}

/** Reader-visible figures appear in batches while a long book is still landing. */
const REFRESH_EVERY = 8;

const inFlight = new Set<string>();

/** Whether a background blob write for this book is still running. */
export function isStoringBlobs(bookId: string): boolean {
	return inFlight.has(bookId);
}

/**
 * Write a book's blobs that are not stored yet and record each on the book.
 * Like `storeBookImages`, a failure only costs figures, so it is logged and
 * reported, never thrown. Returns how many the book now records.
 */
export async function storeBookBlobs(
	bookId: string,
	blobs: readonly PendingBlob[],
	store: BlobBackend,
): Promise<number> {
	const refresh = () => queryClient.invalidateQueries({ queryKey: bookKeys.images(bookId) });
	let recorded = 0;
	inFlight.add(bookId);
	try {
		for (const { bytes, ...row } of blobs) {
			const done = hold(row.sha256);
			try {
				await serialized(row.sha256, async () => {
					if (!(await store.has(row.sha256))) await store.write(row.sha256, bytes);
				});
				if (!(await queries.addBookBlob({ bookId, ...row }))) {
					done();
					await releaseBlobs([row.sha256], store);
					break;
				}
			} finally {
				done();
			}
			recorded++;
			if (recorded % REFRESH_EVERY === 0) void refresh();
		}
	} catch (err) {
		log.warn("blobs", `book_blobs_write_error for ${bookId}:`, err);
		reportEvent("book_blobs_write_error", { message: errorMessage(err) });
	} finally {
		inFlight.delete(bookId);
		void refresh();
	}
	return recorded;
}

/** Remove each blob no book records any more. */
export async function releaseBlobs(
	shas: readonly string[],
	store: BlobBackend | null = blobBackend(),
): Promise<void> {
	if (!store) return;
	for (const sha256 of shas) {
		await serialized(sha256, async () => {
			if (isHeld(sha256)) return;
			if ((await queries.countBookBlobUsers(sha256)) > 0) return;
			await store.remove(sha256).catch(() => {});
		});
	}
}

/** A blob younger than this survives the sweep: another tab may be between its write and its row. */
const SWEEP_MIN_AGE_MS = 10 * 60 * 1000;

/**
 * Remove stored blobs no book records: a delete pulled from sync drops the
 * rows without touching the files. Returns how many it removed.
 */
export async function sweepBlobs(
	store: BlobBackend | null = blobBackend(),
	now = Date.now(),
): Promise<number> {
	if (!store) return 0;
	const referenced = await queries.getReferencedBlobShas();
	let removed = 0;
	for (const file of await store.list()) {
		if (referenced.has(file.name) || isHeld(file.name)) continue;
		if (now - file.modifiedAt < SWEEP_MIN_AGE_MS) continue;
		try {
			const gone = await serialized(file.name, async () => {
				if (isHeld(file.name) || (await queries.countBookBlobUsers(file.name)) > 0) return false;
				await store.remove(file.name);
				return true;
			});
			if (gone) removed++;
		} catch (err) {
			log.warn("blobs", `sweep could not remove ${file.name}:`, err);
		}
	}
	return removed;
}

/** A synced book's image this device lacks comes from the server on first read. */
async function readBlob(bookId: string, key: string, store: BlobBackend) {
	const sha256 = SHA256.test(key) ? key : movedImageSha(bookId, key);
	if (!sha256) return null;
	const row = await queries.getBookBlob(bookId, sha256);
	if (!row) return sha256 === key ? downloadBookBlob(bookId, sha256, store) : null;
	return { row, bytes: await store.read(sha256) };
}

/**
 * A reader's image loader: a blob image as an object URL, cached for the
 * session, else the `book_images` data URL. `release` revokes every URL it
 * made; the caller calls it when the reader closes.
 */
export function createBookImageLoader(
	bookId: string,
	store: BlobBackend | null = blobBackend(),
): { load: (key: string) => Promise<string | null>; release: () => void } {
	const urls = new Map<string, Promise<string | null>>();
	let released = false;
	const fetchImage = (key: string) => {
		const url = (async () => {
			const found = store ? await readBlob(bookId, key, store).catch(() => null) : null;
			if (!found) return queries.getBookImageData(bookId, key);
			if (released) return null;
			return URL.createObjectURL(new Blob([found.bytes], { type: found.row.mime }));
		})();
		urls.set(key, url);
		// A missing archive image may land later (an import still writing, a repair), so its miss is
		// not kept; a missing blob is until its row lands, or every render would ask the server again.
		if (!SHA256.test(key))
			void url.then(
				(found) => {
					if (found === null && urls.get(key) === url) urls.delete(key);
				},
				() => {},
			);
		return url;
	};
	const load = (key: string) => {
		const cached = urls.get(key);
		if (!cached) return fetchImage(key);
		if (!SHA256.test(key)) return cached;
		return cached.then(async (url) => {
			const isRepaired = url === null && !!(await queries.getBookBlob(bookId, key));
			if (!isRepaired) return url;
			const current = urls.get(key);
			return current && current !== cached ? current : fetchImage(key);
		});
	};
	const release = () => {
		released = true;
		for (const url of urls.values())
			void url.then((u) => {
				if (u?.startsWith("blob:")) URL.revokeObjectURL(u);
			});
		urls.clear();
	};
	return { load, release };
}

/** A blob image as a data URL; else the `book_images` row. */
export async function bookImageDataUrl(
	bookId: string,
	key: string,
	store: BlobBackend | null = blobBackend(),
): Promise<string | null> {
	const found = store ? await readBlob(bookId, key, store).catch(() => null) : null;
	if (!found) return queries.getBookImageData(bookId, key);
	return `data:${found.row.mime};base64,${arrayBufferToBase64(found.bytes)}`;
}

/** An image's bytes, from its blob or its `book_images` row; null when neither is here. */
export async function bookImageBytes(
	bookId: string,
	key: string,
	store: BlobBackend | null = blobBackend(),
): Promise<ArrayBuffer | null> {
	const found = store ? await readBlob(bookId, key, store).catch(() => null) : null;
	if (found) return found.bytes;
	const row = await queries.getBookImage(bookId, key);
	return row ? base64ToArrayBuffer(row.data) : null;
}

/** Off the start-up path, like the originals sweep. */
const MAINTENANCE_DELAY_MS = 8000;
let maintenanceStarted = false;

export function startBlobsMaintenance(): void {
	if (maintenanceStarted) return;
	maintenanceStarted = true;
	setTimeout(async () => {
		try {
			const removed = await sweepBlobs();
			if (removed) log("blobs", `sweep removed ${removed} unreferenced image blobs`);
		} catch (err) {
			log.warn("blobs", "sweep failed:", err);
		}
		const store = blobBackend();
		if (!store) return;
		try {
			const result = await moveLegacyImages(store);
			if (result.images) log("blobs", `moved ${result.images} images of ${result.books} books`);
		} catch (err) {
			log.warn("blobs", "image move failed:", err);
		}
	}, MAINTENANCE_DELAY_MS);
}
