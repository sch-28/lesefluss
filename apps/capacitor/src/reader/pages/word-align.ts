/** Past this many cells the alignment matches exact runs instead (a page of thousands of words). */
const MAX_LCS_CELLS = 1_500_000;
/** How far ahead the run match looks for a page word in the book's. */
const RUN_LOOKAHEAD = 24;
/** For each of `page`'s words, the index of the `book` word it is, keeping both orders; null where none is. */
export function align(page: readonly string[], book: readonly string[]): (number | null)[] {
	return page.length * book.length <= MAX_LCS_CELLS ? lcs(page, book) : runs(page, book);
}

/** Most page words one book word is found split into. */
const MAX_SPLIT = 4;

/**
 * Links page words left unlinked that together spell the book word due next: a PDF imported before
 * runs a gap parts were spaced holds "HamburgDer" where its page now shows "Hamburg" and "Der".
 */
export function linkSplitWords(
	page: readonly string[],
	book: readonly string[],
	linked: (number | null)[],
): (number | null)[] {
	let due = 0;
	for (let i = 0; i < page.length; i++) {
		const at = linked[i];
		if (at !== null) {
			due = at + 1;
			continue;
		}
		if (!page[i] || !book[due]?.startsWith(page[i])) continue;
		const next = linked.slice(i).find((index) => index !== null) ?? book.length;
		if (due >= next) continue;
		let joined = "";
		for (let k = i; k < Math.min(page.length, i + MAX_SPLIT) && linked[k] === null; k++) {
			joined += page[k];
			if (k === i || joined !== book[due]) continue;
			linked.fill(due, i, k + 1);
			i = k;
			due++;
			break;
		}
	}
	return linked;
}

function lcs(a: readonly string[], b: readonly string[]): (number | null)[] {
	const n = a.length;
	const m = b.length;
	const width = m + 1;
	// Suffix lengths, so the walk below goes forward and takes the earliest match. The cell cap keeps
	// the shorter side, and so every length, under 16 bits.
	const table = new Uint16Array((n + 1) * width);
	for (let i = n - 1; i >= 0; i--)
		for (let j = m - 1; j >= 0; j--)
			table[i * width + j] =
				a[i] && a[i] === b[j]
					? table[(i + 1) * width + j + 1] + 1
					: Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
	const out: (number | null)[] = new Array(n).fill(null);
	let i = 0;
	let j = 0;
	while (i < n && j < m) {
		if (a[i] && a[i] === b[j]) out[i++] = j++;
		else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) i++;
		else j++;
	}
	return out;
}

function runs(a: readonly string[], b: readonly string[]): (number | null)[] {
	let at = 0;
	return a.map((word) => {
		if (!word) return null;
		for (let j = at; j < Math.min(b.length, at + RUN_LOOKAHEAD); j++) {
			if (b[j] !== word) continue;
			at = j + 1;
			return j;
		}
		return null;
	});
}
