import type { Book, Collection } from "../../services/db/schema";

/**
 * The collection's own picture, or null for the default fan of member covers:
 * a custom image, else the picked member's cover while that book is still a
 * member in the library and has a cover.
 */
export function collectionCoverSrc(
	collection: Pick<Collection, "coverBookId" | "coverImage">,
	members: readonly Pick<Book, "id">[],
	covers: ReadonlyMap<string, string>,
): string | null {
	if (collection.coverImage) return collection.coverImage;
	const picked = collection.coverBookId;
	if (!picked || !members.some((b) => b.id === picked)) return null;
	return covers.get(picked) ?? null;
}
