import type { Book } from "../db/schema";

export type PlaceConnection = {
	id: string;
	sharedBy?: string | null;
	sharedByConnectorId?: string | null;
};

type PlacedBook = Pick<Book, "sourceConnectorId"> &
	Partial<Pick<Book, "isCopy" | "copyOwnerId" | "copyConnectorId">>;

/**
 * The connection a book's place opens through. An own book's names one of
 * the user's rows by id. A copy's names its owner's connection, so it binds
 * only to the row that owner gave this account: an id alone never opens
 * storage someone else shared.
 */
export function placeConnectionOf<C extends PlaceConnection>(
	book: PlacedBook,
	connections: readonly C[],
): C | undefined {
	if (book.isCopy) {
		const { copyOwnerId, copyConnectorId } = book;
		if (!copyOwnerId || !copyConnectorId) return undefined;
		return connections.find(
			(row) => row.sharedBy === copyOwnerId && row.sharedByConnectorId === copyConnectorId,
		);
	}
	return connections.find((row) => row.id === book.sourceConnectorId);
}
