import { queryTokens } from "./fts-query";
import { type Passage, splitPassages } from "./passages";
import { type Folded, folded, type WordMatch, wordMatches, wordPattern } from "./text-marks";

/** One place the query is found: from its first matched word to its last, and each word's `[start, end)`. */
export type TextHit = { start: number; end: number; matches: [number, number][] };

/** Hits listed per book search; a list at the cap means at least that many. */
export const BOOK_HIT_LIMIT = 100;

let cached: { text: string; folded: Folded; passages: Passage[] } | null = null;

/** Folding a book takes a moment, and a search re-runs on every key over the same text. */
function prepared(text: string) {
	if (cached?.text !== text) cached = { text, folded: folded(text), passages: splitPassages(text) };
	return cached;
}

/** Runs of `found` that hold every query word, each ending at the first word that completes it, without overlap. */
function* windows(found: readonly WordMatch[], words: number): Generator<WordMatch[]> {
	const counts = new Array<number>(words).fill(0);
	let held = 0;
	let left = 0;
	for (let right = 0; right < found.length; right++) {
		const word = found[right].word;
		if (counts[word]++ === 0) held++;
		if (held < words) continue;
		while (counts[found[left].word] > 1) counts[found[left++].word]--;
		yield found.slice(left, right + 1);
		counts.fill(0);
		held = 0;
		left = right + 1;
	}
}

/**
 * Where `raw` is found in `text`, matched as the library's book text search matches it:
 * every word of the query in one index passage, in any order, case and accents ignored,
 * the last word as the start of a word. Each hit is the first run after the last one that holds every word.
 */
export function findInText(text: string, raw: string, limit = BOOK_HIT_LIMIT): TextHit[] {
	const pattern = wordPattern(queryTokens(raw));
	if (!pattern || !text) return [];
	const book = prepared(text);
	const hits: TextHit[] = [];
	let passage = 0;
	let inPassage: WordMatch[] = [];
	const flush = () => {
		for (const run of windows(inPassage, pattern.words)) {
			if (hits.length >= limit) return;
			hits.push({
				start: run[0].start,
				end: run[run.length - 1].end,
				matches: run.map((m): [number, number] => [m.start, m.end]),
			});
		}
	};
	for (const match of wordMatches(text, book.folded, pattern.regex)) {
		let end = book.passages[passage].start + book.passages[passage].length;
		if (match.start >= end) {
			flush();
			if (hits.length >= limit) return hits;
			inPassage = [];
			while (match.start >= end) {
				passage++;
				end = book.passages[passage].start + book.passages[passage].length;
			}
		}
		inPassage.push(match);
	}
	flush();
	return hits;
}
