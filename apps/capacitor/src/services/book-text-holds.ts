const holds = new Map<string, number>();
const freedListeners = new Set<(bookId: string) => void>();

/**
 * Marks a book's text as in use by something that counts positions in the
 * revision it loaded (an open reader, a transfer to or position sync with the
 * single-book device): a pull leaves the book at that revision until the last
 * hold is released, and takes the new one on a later sync. Returns the release.
 */
export function holdBookText(bookId: string): () => void {
	holds.set(bookId, (holds.get(bookId) ?? 0) + 1);
	let released = false;
	return () => {
		if (released) return;
		released = true;
		const left = (holds.get(bookId) ?? 1) - 1;
		if (left > 0) {
			holds.set(bookId, left);
			return;
		}
		holds.delete(bookId);
		for (const listener of freedListeners) listener(bookId);
	};
}

export function isBookTextHeld(bookId: string): boolean {
	return holds.has(bookId);
}

/** Called each time the last hold on a book's text is released. Returns the unsubscribe. */
export function onBookTextFreed(listener: (bookId: string) => void): () => void {
	freedListeners.add(listener);
	return () => {
		freedListeners.delete(listener);
	};
}
