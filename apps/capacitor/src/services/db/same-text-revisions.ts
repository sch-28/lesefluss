/**
 * Revisions of a book known to keep its text word for word (identity
 * revisions), so a position counted in one counts the same words in the
 * other. Recorded before the take-in commits: a server revision's text is
 * fixed per number, so the step holds whether or not this device takes it in.
 * A device revising alone numbers its own revisions, so a word-changing
 * take-in forgets the book's steps. In memory: after a restart every reader
 * seeds from the row again.
 */
const steps = new Map<string, Map<number, number>>();

export function recordSameTextRevision(bookId: string, fromRev: number, toRev: number): void {
	if (toRev <= fromRev) return;
	let book = steps.get(bookId);
	if (!book) {
		book = new Map();
		steps.set(bookId, book);
	}
	book.set(fromRev, toRev);
}

/** `rev` and every later revision reached from it through identity steps. */
export function revisionsWithSameText(bookId: string, rev: number): number[] {
	const book = steps.get(bookId);
	const revs = [rev];
	for (let at = book?.get(rev); at !== undefined; at = book?.get(at)) revs.push(at);
	return revs;
}

export function forgetSameTextRevisions(bookId: string): void {
	steps.delete(bookId);
}
