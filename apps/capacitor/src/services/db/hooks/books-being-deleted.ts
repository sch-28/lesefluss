/**
 * Books a running delete will remove. The library list leaves them out at once, even when it
 * reloads mid-delete (opening the library, a sync pull), so they never show while their rows
 * are still going one by one.
 */
const deleting = new Set<string>();

export function hideWhileDeleting(ids: Iterable<string>): () => void {
	const mine = [...ids].filter((id) => !deleting.has(id));
	for (const id of mine) deleting.add(id);
	return () => {
		for (const id of mine) deleting.delete(id);
	};
}

export function withoutBeingDeleted<T extends { id: string }>(books: T[]): T[] {
	return deleting.size === 0 ? books : books.filter((b) => !deleting.has(b.id));
}
