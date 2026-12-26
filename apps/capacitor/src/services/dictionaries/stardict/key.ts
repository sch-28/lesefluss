const EDGE = /^[\p{P}\s]$/u;

/**
 * What a headword and a looked-up word both fold to before they are compared:
 * NFKC, lower case, punctuation at either end dropped. A word that is nothing
 * but punctuation keeps it, so "?" still finds its own entry. Trimmed by a scan
 * from each end, not a regex: an anchored edge regex backtracks quadratically on
 * a long run of punctuation inside a crafted word.
 */
export function lookupKey(word: string): string {
	const folded = word.normalize("NFKC").toLowerCase();
	const chars = Array.from(folded);
	let start = 0;
	let end = chars.length;
	while (start < end && EDGE.test(chars[start] as string)) start++;
	while (end > start && EDGE.test(chars[end - 1] as string)) end--;
	return chars.slice(start, end).join("") || folded.trim();
}
