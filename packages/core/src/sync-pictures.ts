import { sha256Hex } from "./content-hash";

/**
 * Request header in which a client names the picked pictures it holds, so the
 * pull leaves out every one that is the same on the server: `b:<bookId>@<rev>`
 * per book with a custom cover revision, `g:<entryId>@<fingerprint>` per
 * glossary entry with a picture, comma-separated.
 */
export const SYNC_HAVE_PICTURES_HEADER = "X-Sync-Have-Pictures";

/**
 * Reads picked pictures: a book's `customCover` and a glossary entry's `image`.
 * A client without it (3.0 and older) gets neither, as it would only drop them.
 */
export const PICTURES_CAPABILITY = "pictures:v1";

/**
 * A server that leaves a picture out of the pull when the client named the
 * same one in `SYNC_HAVE_PICTURES_HEADER`. Only a server lists it: without it
 * an absent picture means the server holds none.
 */
export const PICTURE_DELTA_CAPABILITY = "picture-delta";

export function serverSendsPictureDelta(
	serverCapabilities: readonly string[] | undefined,
): boolean {
	return serverCapabilities?.includes(PICTURE_DELTA_CAPABILITY) ?? false;
}

const FINGERPRINT_CHARS = 16;

/** Names one picture's bytes; both sides compute it from the data URL. */
export function pictureFingerprint(image: string): string {
	return sha256Hex(new TextEncoder().encode(image)).slice(0, FINGERPRINT_CHARS);
}

export const bookPictureKey = (bookId: string) => `b:${bookId}`;
export const glossaryPictureKey = (entryId: string) => `g:${entryId}`;

/** Picture key to the cover revision (as digits) or the picture's fingerprint. */
export type HavePictures = Map<string, string>;

const ENTRY = /^([bg]:[^@,\s]{1,64})@([0-9a-f]{16}|\d{1,16})$/;
const MAX_ENTRIES = 50_000;

export function formatHavePictures(pictures: ReadonlyMap<string, string>): string {
	const entries: string[] = [];
	for (const [key, value] of pictures) {
		const entry = `${key}@${value}`;
		if (ENTRY.test(entry)) entries.push(entry);
	}
	return entries.join(",");
}

/** Malformed entries count as none: the server then sends that picture. */
export function parseHavePictures(value: string | null | undefined): HavePictures {
	const pictures: HavePictures = new Map();
	if (!value) return pictures;
	for (const raw of value.split(",", MAX_ENTRIES)) {
		const match = ENTRY.exec(raw.trim());
		if (match?.[1] && match[2]) pictures.set(match[1], match[2]);
	}
	return pictures;
}
