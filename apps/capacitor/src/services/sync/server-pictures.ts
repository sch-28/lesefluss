import { Preferences } from "@capacitor/preferences";
import {
	bookPictureKey,
	glossaryPictureKey,
	type HavePictures,
	pictureFingerprint,
	type SyncBook,
	type SyncGlossaryEntry,
	type SyncPayload,
	serverSendsPictureDelta,
} from "@lesefluss/core";
import { log } from "../../utils/log";

/**
 * The picked pictures the server holds, as of the last pull and the pushes
 * since: a book's custom cover by its revision, a glossary picture by its
 * fingerprint. A push leaves out what is listed here unchanged, and a pull
 * lists this device's own so the server leaves out what it holds alike.
 *
 * Persisted for the same reason as the server content ids: a cold start's first
 * push would otherwise resend every picture.
 */

const KEY = "sync_server_pictures";
const DELTA_KEY = "sync_server_sends_picture_delta";

let cache: HavePictures | null = null;
let sendsDelta: boolean | null = null;

export async function getServerPictures(): Promise<HavePictures> {
	if (cache) return cache;
	const pictures: HavePictures = new Map();
	const { value } = await Preferences.get({ key: KEY });
	if (value) {
		try {
			const parsed: unknown = JSON.parse(value);
			if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
				for (const [key, held] of Object.entries(parsed)) {
					if (typeof held === "string") pictures.set(key, held);
				}
			}
		} catch (err) {
			// Falling back to empty costs one push that resends the pictures.
			log.warn("sync", "server pictures record unreadable, resetting:", err);
		}
	}
	cache = pictures;
	return cache;
}

export async function setServerPictures(pictures: HavePictures): Promise<void> {
	cache = pictures;
	await Preferences.set({ key: KEY, value: JSON.stringify(Object.fromEntries(pictures)) });
}

export async function clearServerPictures(): Promise<void> {
	cache = null;
	sendsDelta = null;
	await Preferences.remove({ key: KEY });
	await Preferences.remove({ key: DELTA_KEY });
}

/**
 * Whether the last pull found a server that takes the pictures header. A 3.0
 * server's CORS allow-list refuses any header it does not know, which fails
 * the whole pull, so the header waits until a pull has said so.
 */
export async function getServerSendsPictureDelta(): Promise<boolean> {
	if (sendsDelta === null) {
		const { value } = await Preferences.get({ key: DELTA_KEY });
		sendsDelta ??= value === "1";
	}
	return sendsDelta;
}

export async function setServerSendsPictureDelta(sends: boolean): Promise<void> {
	sendsDelta = sends;
	if (sends) await Preferences.set({ key: DELTA_KEY, value: "1" });
	else await Preferences.remove({ key: DELTA_KEY });
}

/** This device's pictures, for the pull to name. */
export function localPictures(
	books: readonly { id: string; customCoverUpdatedAt: number; deleted: boolean }[],
	entries: readonly { id: string; image: string | null }[],
): HavePictures {
	const pictures: HavePictures = new Map();
	for (const book of books) {
		if (!book.deleted && book.customCoverUpdatedAt > 0) {
			pictures.set(bookPictureKey(book.id), String(book.customCoverUpdatedAt));
		}
	}
	for (const entry of entries) {
		if (entry.image) pictures.set(glossaryPictureKey(entry.id), pictureFingerprint(entry.image));
	}
	return pictures;
}

/**
 * What the server holds after a pull that named `listed`. A picture the answer
 * left out is the one listed only when the server says it leaves out what
 * matches; an older server always sends them.
 */
export function serverPicturesAfterPull(
	listed: HavePictures,
	answer: {
		books: readonly Pick<SyncBook, "bookId" | "customCoverUpdatedAt">[];
		glossaryEntries?: readonly Pick<SyncGlossaryEntry, "entryId" | "image">[];
		serverCapabilities?: string[];
	},
): HavePictures {
	const delta = serverSendsPictureDelta(answer.serverCapabilities);
	const held: HavePictures = new Map();
	const keepListed = (key: string) => {
		const value = listed.get(key);
		if (delta && value !== undefined) held.set(key, value);
	};
	for (const book of answer.books) {
		const key = bookPictureKey(book.bookId);
		if (typeof book.customCoverUpdatedAt === "number") {
			held.set(key, String(book.customCoverUpdatedAt));
		} else if (book.customCoverUpdatedAt === undefined) keepListed(key);
	}
	for (const entry of answer.glossaryEntries ?? []) {
		const key = glossaryPictureKey(entry.entryId);
		if (entry.image === undefined) keepListed(key);
		else if (entry.image) held.set(key, pictureFingerprint(entry.image));
	}
	return held;
}

/**
 * The push without the pictures the server already holds. A glossary entry
 * without a picture sends its null only to remove one the server holds.
 */
export function withoutHeldPictures(payload: SyncPayload, held: HavePictures): SyncPayload {
	return {
		...payload,
		books: payload.books.map((book) => {
			if (book.customCoverUpdatedAt == null) return book;
			if (held.get(bookPictureKey(book.bookId)) !== String(book.customCoverUpdatedAt)) return book;
			const { customCover: _cover, customCoverUpdatedAt: _rev, ...rest } = book;
			return rest;
		}),
		glossaryEntries: payload.glossaryEntries?.map((entry) => {
			if (entry.image === undefined) return entry;
			const heldPicture = held.get(glossaryPictureKey(entry.entryId));
			const isHeld =
				entry.image === null
					? heldPicture === undefined
					: heldPicture === pictureFingerprint(entry.image);
			if (!isHeld) return entry;
			const { image: _image, ...rest } = entry;
			return rest;
		}),
	};
}

/** What the server holds once it committed `sent`, but for the pictures it turned away. */
export function serverPicturesAfterPush(
	held: HavePictures,
	sent: SyncPayload,
	refused: { bookIds: Iterable<string>; glossaryEntryIds: Iterable<string> },
): HavePictures {
	const refusedBooks = new Set(refused.bookIds);
	const refusedEntries = new Set(refused.glossaryEntryIds);
	const next = new Map(held);
	for (const book of sent.books) {
		if (book.customCoverUpdatedAt == null || refusedBooks.has(book.bookId)) continue;
		next.set(bookPictureKey(book.bookId), String(book.customCoverUpdatedAt));
	}
	for (const entry of sent.glossaryEntries ?? []) {
		if (entry.image === undefined || refusedEntries.has(entry.entryId)) continue;
		const key = glossaryPictureKey(entry.entryId);
		if (entry.image) next.set(key, pictureFingerprint(entry.image));
		else next.delete(key);
	}
	return next;
}
