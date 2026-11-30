import {
	COLLECTION_SHARE_ENTRIES_MAX,
	type CollectionShareBody,
	type CollectionShareSnapshot,
	collectionShareMatcher,
	SHA256_HEX,
} from "@lesefluss/core";
import type { CollectionSlot } from "../../pages/library/ordered-collection";
import type { SharedCopyPlace } from "../db/queries/shared-collection-copy";

type SentEntry = CollectionShareBody["entries"][number];

/**
 * What a share sends of a collection: each place's title, number and, where the
 * sender has the file, its hash for the server to key. Null when the list is
 * empty or longer than a share may be.
 */
export function sharedEntriesOf(slots: readonly CollectionSlot[]): SentEntry[] | null {
	const entries: SentEntry[] = [];
	for (const slot of slots) {
		if (slot.kind === "gap") continue;
		const source = slot.kind === "book" ? slot.row.book : slot.entry;
		const title = source.title.trim();
		if (!title) continue;
		entries.push({
			title,
			number: slot.index,
			sourceSha256:
				source.sourceSha256 && SHA256_HEX.test(source.sourceSha256) ? source.sourceSha256 : null,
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
