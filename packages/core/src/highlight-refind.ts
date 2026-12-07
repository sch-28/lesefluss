import { buildWordIndex, type TokenizerVersion } from "./engine";
import { type WordIndex, wordPos } from "./word-index";

/** How far from its snapped anchor a highlight's text is looked for, in words. */
export const REFIND_RADIUS_WORDS = 2000;

const bare = (word: string) => word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");

export type WordRange = { startWord: number; endWord: number };

/**
 * Where a highlight's text sits in a book near `near`, the range a revision
 * snapped it to; the match closest to it wins. Null when the text is gone.
 * The first and last word may be cut, since a highlight can start or end inside a word;
 * a one-word highlight must match a whole word, or a short one lands inside any longer word.
 */
export function refindHighlightRange(
	index: WordIndex,
	text: string | null,
	tokenizerVersion: TokenizerVersion,
	near: WordRange,
	radius = REFIND_RADIUS_WORDS,
): WordRange | null {
	const needle = text ? buildWordIndex(text, tokenizerVersion).map((e) => e.word) : [];
	const count = index.wordCount;
	if (needle.length === 0 || needle.length > count) return null;

	const wordAt = (i: number) => index.wordAt(wordPos(i)).word;
	const last = needle.length - 1;
	const matchesAt = (i: number): boolean => {
		if (last === 0) return bare(wordAt(i)) === bare(needle[0] ?? "");
		if (!wordAt(i).endsWith(needle[0] ?? "")) return false;
		for (let k = 1; k < last; k++) if (wordAt(i + k) !== needle[k]) return false;
		return wordAt(i + last).startsWith(needle[last] ?? "");
	};

	const lo = Math.max(0, near.startWord - radius);
	const hi = Math.min(count - needle.length, near.endWord + radius);
	let best: number | null = null;
	for (let i = lo; i <= hi; i++) {
		if (!matchesAt(i)) continue;
		if (best === null || Math.abs(i - near.startWord) < Math.abs(best - near.startWord)) best = i;
	}
	return best === null ? null : { startWord: best, endWord: best + needle.length - 1 };
}
