/** Matches the importer's blob budget (`BLOB_IMAGE_LIMITS`); a larger upload is refused before it is signed. */
export const SYNC_BLOB_MAX_BYTES = 1024 * 1024;

/**
 * Raster types only. SVG can carry script, so an SVG figure stays on the
 * device that imported it and the book syncs without it.
 */
export const SYNC_BLOB_MIMES = ["image/jpeg", "image/png", "image/webp", "image/gif"] as const;
export type SyncBlobMime = (typeof SYNC_BLOB_MIMES)[number];

export const SHA256_HEX = /^[0-9a-f]{64}$/;

export function isSyncableBlob<T extends { mime: string }>(
	blob: T,
): blob is T & { mime: SyncBlobMime } {
	return (SYNC_BLOB_MIMES as readonly string[]).includes(blob.mime);
}

export const BLOB_STORE_NOT_CONFIGURED = "blob_store_not_configured";

export type BlobPrepareRequest = { sha256: string; bytes: number; mime: SyncBlobMime };

/**
 * `have`: the account already holds the blob, nothing to send. `upload`: PUT
 * the bytes to `url` with exactly `headers`, then finalize `uploadId`.
 */
export type BlobPrepareResponse =
	| { status: "have" }
	| { status: "upload"; uploadId: string; url: string; headers: Record<string, string> };

export type BlobFinalizeRequest = { uploadId: string };

export type BlobFinalizeResponse = { status: "stored" };

/** A short-lived URL for the bytes, with what the server measured of them. */
export type BlobGetResponse = {
	url: string;
	mime: SyncBlobMime;
	bytes: number;
	width: number;
	height: number;
};
