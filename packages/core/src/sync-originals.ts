import type { CONTENT_QUOTA_EXCEEDED } from "./sync";

/**
 * Every part but the last is exactly this long (R2 wants equal parts). The
 * client hashes the file in parts of this size before it reserves.
 */
export const ORIGINAL_PART_BYTES = 8 * 1024 * 1024;

/** How many signed part URLs one `parts` call hands out. */
export const ORIGINAL_PART_WINDOW = 8;

export const ORIGINAL_MAX_PARTS = 10_000;

export function originalPartCount(bytes: number): number {
	return Math.ceil(bytes / ORIGINAL_PART_BYTES);
}

/** The byte length of part `partNumber` (1-based) of a file of `bytes`. */
export function originalPartBytes(bytes: number, partNumber: number): number {
	return Math.min(ORIGINAL_PART_BYTES, bytes - (partNumber - 1) * ORIGINAL_PART_BYTES);
}

/**
 * `sha256` is the book's fingerprint (`sourceSha256`); `parts` the SHA-256 of
 * each `ORIGINAL_PART_BYTES` slice of the file, in order, all lowercase hex.
 */
export type OriginalReserveRequest = {
	bookId: string;
	sha256: string;
	bytes: number;
	/** Must be `ORIGINAL_PART_BYTES`; sent so a client built for another part size is refused, not misread. */
	partBytes: number;
	/** SHA-256 hex of each part in order; with one part, the file's own `sha256`. */
	parts: string[];
	/**
	 * Sent without the user asking (a text book's original after import): the
	 * file gives way when the account needs the room. A request without it
	 * keeps the file for good, also one first sent unasked.
	 */
	unasked?: true;
};

/** `have`: the account already stores this file. `upload`: fetch part URLs for `uploadId`, then complete it. */
export type OriginalReserveResponse =
	| { status: "have" }
	| { status: "upload"; uploadId: string; partBytes: number; partCount: number; expiresAt: number };

/** `from` is the first 1-based part number of the window. */
export type OriginalPartsRequest = { uploadId: string; from: number };

/** PUT each part's bytes to `url` with exactly `headers`. */
export type OriginalPartsResponse = {
	parts: { partNumber: number; url: string; headers: Record<string, string> }[];
	expiresAt: number;
};

export type OriginalCompleteRequest = { uploadId: string };

export type OriginalCompleteResponse = { status: "stored" };

/** 409 from complete: these parts have not arrived yet; the upload stays open. */
export type OriginalIncomplete = { error: string; missingParts: number[] };

/**
 * A short-lived URL for the account's own copy of a book's file. The server
 * checked every part's hash, not the file's: hash the download against
 * `sha256` before keeping it.
 */
export type OriginalDownloadResponse = { url: string; bytes: number; sha256: string };

/** The 413 of a reserve whose file does not fit, refused before any byte moves. */
export type OriginalQuotaExceeded = {
	error: string;
	code: typeof CONTENT_QUOTA_EXCEEDED;
	needed: number;
	free: number;
	quota: number;
};

/**
 * Cloud storage: the account's stored files, largest first, each with the
 * title of a live book that has it. `usedBytes` and `quotaBytes` are the
 * content quota's; `originalBytes` is the share of `usedBytes` original files
 * (and their open reservations) take. `textOriginalBytes`, the stored originals
 * of text books, is the part of it that gives way first; absent from a server
 * that predates it.
 */
export type OriginalListResponse = {
	usedBytes: number;
	quotaBytes: number;
	originalBytes: number;
	textOriginalBytes?: number;
	/** `yields`: a text book's original sent unasked, which Settings counts apart and removes all at once. */
	files: { sha256: string; bytes: number; title: string; yields?: boolean }[];
};

/**
 * Stop syncing: the server copy goes, the books and every device's local file stay.
 * `onlyPending` drops only a reservation: a stored file stays and the answer is 409 with `stored: true`.
 * A server that predates it ignores the field.
 */
export type OriginalRemoveRequest =
	| { sha256: string; onlyPending?: boolean }
	/** Every text book's stored original, the "Remove all" of Settings. */
	| { allTextBooks: true };
