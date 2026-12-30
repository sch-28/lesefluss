import { z } from "zod";
import type { CollectionReadState } from "./collection-read";
import type { SocialIdentity } from "./social";
import { socialActionErrorMessage } from "./social";
import { isSafeStoragePath } from "./storage-path";
import {
	BOOK_SOURCE_PATH_MAX,
	COLLECTION_ENTRY_TITLE_MAX,
	COLLECTION_NAME_MAX,
	CONNECTOR_ID_PATTERN,
} from "./sync";
import { SHA256_HEX } from "./sync-blobs";

export const COLLECTION_SHARE_ENTRIES_MAX = 2000;
const COLLECTION_SHARE_NUMBER_MAX = 1_000_000;

/** The share does not know the connection's kind; the reading device checks the path again for it. */
export const sharedStoragePlace = z.object({
	connectorId: z.string().regex(CONNECTOR_ID_PATTERN),
	path: z
		.string()
		.min(1)
		.max(BOOK_SOURCE_PATH_MAX)
		.refine(
			(path) => isSafeStoragePath(path, "s3") || isSafeStoragePath(path, "opds"),
			"A plain path inside the connection",
		),
});
export type SharedStoragePlace = z.infer<typeof sharedStoragePlace>;

const sentEntry = z.object({
	title: z.string().trim().min(1).max(COLLECTION_ENTRY_TITLE_MAX),
	number: z.number().finite().min(0).max(COLLECTION_SHARE_NUMBER_MAX).nullable().optional(),
	/** Never stored: the server keeps only its keyed digest (`matchKey`). */
	sourceSha256: z.string().regex(SHA256_HEX).nullable().optional(),
	/**
	 * The sender's own book for a place whose file hash she has not read yet:
	 * the server keys the place once that book's hash syncs. Never shown to anyone.
	 */
	bookId: z.string().min(1).max(100).optional(),
	/** Sent only when the sender includes where books are in her storage. */
	storage: sharedStoragePlace.optional(),
});

/** Shares an ordered collection as a list, or sends an update of one already shared with this friend. */
export const CollectionShareBodySchema = z.object({
	recipientId: z.string().min(1).max(100),
	collectionId: z.string().min(1).max(100),
	name: z.string().trim().min(1).max(COLLECTION_NAME_MAX),
	entries: z.array(sentEntry).min(1).max(COLLECTION_SHARE_ENTRIES_MAX),
	/** The first share needs this true; afterwards it is ignored. */
	confirmRights: z.boolean().optional(),
	/** Also invites the friend to read the list together (a collection buddy read). */
	readTogether: z.boolean().optional(),
});
export type CollectionShareBody = z.infer<typeof CollectionShareBodySchema>;

export const CollectionShareIdBodySchema = z.object({ shareId: z.string().uuid() });

export const CollectionShareRespondBodySchema = z.object({
	shareId: z.string().uuid(),
	/** `leave`: the recipient deleted their copy and wants no more updates. */
	action: z.enum(["accept", "decline", "apply", "leave"]),
	/** The snapshot version the recipient's device has written; needed for accept and apply. */
	version: z.number().int().min(1).optional(),
	/** The recipient's own collection that holds the copy; needed for accept. */
	copyCollectionId: z.string().min(1).max(100).optional(),
});
export type CollectionShareRespondBody = z.infer<typeof CollectionShareRespondBodySchema>;

/** Everything a shared list says about one place: no file or picture, and a storage place only when the sender included it. */
export type CollectionShareEntry = {
	title: string;
	number: number | null;
	/** The keyed digest of the file hash (`collectionShareMatcher`), or null when the sender had no file for the place. */
	matchKey: string | null;
	/** The sender's connection and the file's path in it; absent unless she included storage places. */
	storage?: SharedStoragePlace;
};

/** What the recipient, and only the recipient, reads. */
export type CollectionShareSnapshot = {
	shareId: string;
	name: string;
	version: number;
	/** Keys the `matchKey` digests of this one share; hex. */
	key: string;
	entries: CollectionShareEntry[];
	/** The recipient's copies from earlier rounds of this share, oldest first; absent when there are none. */
	formerCopyIds?: string[];
};

/** A decline stays the recipient's secret: the sender sees it as still pending. */
export type SentCollectionShareState = "pending" | "accepted";
export type SentCollectionShare = {
	shareId: string;
	collectionId: string;
	recipient: SocialIdentity;
	state: SentCollectionShareState;
	version: number;
	updatedAt: number;
	/** Absent while nobody asked to read the list together. */
	together?: CollectionReadState;
};

/** `removed`: taken down after a notice; the device deletes its copy. */
export type ReceivedCollectionShareState = "accepted" | "removed";
export type ReceivedCollectionShare = {
	shareId: string;
	/** Null when the sender is hidden from the recipient. */
	sender: SocialIdentity | null;
	state: ReceivedCollectionShareState;
	copyCollectionId: string;
	updatedAt: number;
	/** True when the sender shared again and the copy is still the older list. */
	updateAvailable: boolean;
	together?: CollectionReadState;
};

export type CollectionShares = {
	sent: SentCollectionShare[];
	received: ReceivedCollectionShare[];
	/** Whether the user already confirmed they may share; absent from an older server. */
	rightsConfirmed?: boolean;
	/**
	 * Shares to the user taken down before any accept of theirs landed, from the
	 * last `COLLECTION_SHARE_REMOVED_RECENT_DAYS`: a copy written by an accept
	 * whose answer was lost goes with them.
	 */
	removedBeforeAccept?: string[];
};

export const COLLECTION_SHARE_REMOVED_RECENT_DAYS = 30;

export type CollectionShareItemState = "pending" | "accepted" | "declined" | "unavailable";

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
	const bytes = new Uint8Array(hex.length / 2);
	for (let i = 0; i < bytes.length; i++)
		bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
	return bytes;
}

/**
 * The digest function of one share: HMAC-SHA256 over the lowercase hex file
 * hash, keyed with the share's key, as hex. The server runs it when it stores
 * a share, the recipient's device over its own files; the output must never
 * change, or a shared list stops finding the recipient's books.
 */
export async function collectionShareMatcher(
	keyHex: string,
): Promise<(sourceSha256: string) => Promise<string>> {
	const subtle = globalThis.crypto?.subtle;
	if (!subtle) throw new Error("WebCrypto is not available");
	const key = await subtle.importKey(
		"raw",
		hexToBytes(keyHex),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	return async (sourceSha256) => {
		const digest = await subtle.sign("HMAC", key, new TextEncoder().encode(sourceSha256));
		return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
	};
}

/** User-facing copy for a refused collection share; the generic social messages cover the rest. */
export function collectionShareErrorMessage(reason: string | undefined): string {
	switch (reason) {
		case "consent_required":
			return "Please confirm you may share this list.";
		case "not_shareable":
			return "This list can't be shared.";
		case "suspended":
			return "Sharing is suspended for your account. Check your inbox for details.";
		case "unavailable":
			return "This shared list is no longer available.";
		case "limit_reached":
			return "You reached today's sharing limit. Try again tomorrow.";
		default:
			return socialActionErrorMessage(reason);
	}
}
