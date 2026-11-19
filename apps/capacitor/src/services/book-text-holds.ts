const holds = new Map<string, number>();

/**
 * Marks a book's text as in use by an open reader, which counts its positions
 * in the revision it loaded: a pull leaves the book at that revision until the
 * last hold is released, and takes the new one on a later sync. Returns the release.
 */
export function holdBookText(bookId: string): () => void {
	holds.set(bookId, (holds.get(bookId) ?? 0) + 1);
	let released = false;
	return () => {
		if (released) return;
		released = true;
		const left = (holds.get(bookId) ?? 1) - 1;
		if (left > 0) holds.set(bookId, left);
		else holds.delete(bookId);
	};
}

export function isBookTextHeld(bookId: string): boolean {
	return holds.has(bookId);
}
