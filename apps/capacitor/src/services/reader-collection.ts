import { createContext } from "react";

/** The collection the reader was opened from, as the reader route's `collection` search param gives it. */
export const ReaderCollectionContext = createContext<string | undefined>(undefined);

export function readerCollectionParam(value: unknown): string | undefined {
	return typeof value === "string" && value.length > 0 && value.length <= 64 ? value : undefined;
}

const keyOf = (bookId: string) => `lesefluss:reader-collection:${bookId}`;

/** The collection this book was last read in on this device; a direct open offers its next book. */
export function rememberedCollection(bookId: string): string | null {
	try {
		return readerCollectionParam(localStorage.getItem(keyOf(bookId))) ?? null;
	} catch {
		return null;
	}
}

export function rememberCollection(bookId: string, collectionId: string): void {
	try {
		localStorage.setItem(keyOf(bookId), collectionId);
	} catch {
		// Storage unavailable: a direct open then offers the book's first ordered collection.
	}
}
