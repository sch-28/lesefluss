import {
	COLLECTION_SHARE_ENTRIES_MAX,
	type CollectionShareBody,
	type CollectionShareSnapshot,
	collectionShareMatcher,
	SHA256_HEX,
	type SharedStoragePlace,
	sharedStoragePlace,
} from "@lesefluss/core";
import type { CollectionSlot } from "../../pages/library/ordered-collection";
import type { SharedCopyPlace } from "../db/queries/shared-collection-copy";
import type { Book } from "../db/schema";

type SentEntry = CollectionShareBody["entries"][number];

/**
 * A book's place in one of the sender's own connections, as a share may carry
 * it: a book from a connection someone else shared with her is not hers to
 * point friends to, and a path the share body would refuse is left out.
 */
function storagePlaceToShare(
	book: Book,
	ownConnectionIds: ReadonlySet<string>,
): SharedStoragePlace | null {
	if (book.isCopy || book.deleted || book.positionUnit !== "page") return null;
	if (!book.sourceConnectorId || !ownConnectionIds.has(book.sourceConnectorId)) return null;
	const place = sharedStoragePlace.safeParse({
		connectorId: book.sourceConnectorId,
		path: book.sourcePath,
	});
	return place.success ? place.data : null;
}

/** An own book in the user's storage whose file's hash the background queue has yet to read. */
const awaitsFingerprint = (book: Book) =>
	book.positionUnit === "page" &&
	!book.deleted &&
	!book.isCopy &&
	!!book.sourceConnectorId &&
	!!book.sourcePath &&
	!book.sourceSha256;

/**
 * What a share sends of a collection: each place's title, number and, where the
 * sender has the file, its hash for the server to key; a storage book whose hash
 * is not read yet names itself, and the server keys the place once it syncs. With `storageFrom` (her
 * own connections' ids) a book's place in one of them goes along too. Null
 * when the list is empty or longer than a share may be.
 */
export function sharedEntriesOf(
	slots: readonly CollectionSlot[],
	storageFrom?: ReadonlySet<string>,
): SentEntry[] | null {
	const entries: SentEntry[] = [];
	for (const slot of slots) {
		if (slot.kind === "gap") continue;
		const source = slot.kind === "book" ? slot.row.book : slot.entry;
		const title = source.title.trim();
		if (!title) continue;
		const storage =
			storageFrom && slot.kind === "book" ? storagePlaceToShare(slot.row.book, storageFrom) : null;
		const sourceSha256 =
			source.sourceSha256 && SHA256_HEX.test(source.sourceSha256) ? source.sourceSha256 : null;
		const waitsOn =
			!sourceSha256 && slot.kind === "book" && awaitsFingerprint(slot.row.book)
				? slot.row.book.id
				: null;
		entries.push({
			title,
			number: slot.index,
			sourceSha256,
			...(storage ? { storage } : {}),
			...(waitsOn ? { bookId: waitsOn } : {}),
		});
	}
	return entries.length === 0 || entries.length > COLLECTION_SHARE_ENTRIES_MAX ? null : entries;
}

/**
 * The list's places against the reader's own files: the share's key turns each
 * own file hash into the digest the list carries, so a place whose digest one
 * of them makes is that book; every other place stays without a book.
 */
export async function resolveSharedPlaces(
	snapshot: Pick<CollectionShareSnapshot, "key" | "entries">,
	ownBooks: readonly { id: string; sourceSha256: string }[],
): Promise<SharedCopyPlace[]> {
	const wanted = new Set(snapshot.entries.flatMap((e) => (e.matchKey ? [e.matchKey] : [])));
	const bookByDigest = new Map<string, string>();
	if (wanted.size > 0) {
		const digest = await collectionShareMatcher(snapshot.key);
		for (const book of ownBooks) {
			const key = await digest(book.sourceSha256.toLowerCase());
			if (wanted.has(key) && !bookByDigest.has(key)) bookByDigest.set(key, book.id);
		}
	}
	return snapshot.entries.map((entry) => ({
		title: entry.title,
		number: entry.number,
		bookId: (entry.matchKey && bookByDigest.get(entry.matchKey)) || null,
	}));
}
