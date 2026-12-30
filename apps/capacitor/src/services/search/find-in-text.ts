import { queryTokens } from "./fts-query";
import { type Passage, splitPassages } from "./passages";
import { type Folded, folded, type WordMatch, wordMatches, wordPattern } from "./text-marks";

/** One place the query is found: from its first matched word to its last, and each word's `[start, end)`. */
export type TextHit = { start: number; end: number; matches: [number, number][] };

/** Hits listed per book search, and per "Show more" in the open book. */
export const BOOK_HIT_LIMIT = 100;
/** Hits counted, marked and stepped through in the open book; the rest are found once a step reaches them. */
export const BOOK_STEP_LIMIT = 5000;

let cached: { text: string; folded: Folded; passages: Passage[] } | null = null;

/** Folding a book takes a moment, and a search re-runs on every key over the same text. */
function prepared(text: string) {
	if (cached?.text !== text) cached = { text, folded: folded(text), passages: splitPassages(text) };
	return cached;
}

/** The first index from `from` at which `found` holds every query word; -1 when it never does. */
function completion(found: readonly WordMatch[], from: number, words: number): number {
	const seen = new Set<number>();
	for (let i = from; i < found.length; i++) {
		seen.add(found[i].word);
		if (seen.size === words) return i;
	}
	return -1;
}

/** The last start in `[from, to]` from which the run to `to` still holds every query word. */
function shrunk(found: readonly WordMatch[], from: number, to: number): number {
	const counts = new Map<number, number>();
	for (let i = from; i <= to; i++) counts.set(found[i].word, (counts.get(found[i].word) ?? 0) + 1);
	let left = from;
	while ((counts.get(found[left].word) ?? 0) > 1)
		counts.set(found[left].word, (counts.get(found[left++].word) ?? 0) - 1);
	return left;
}

const span = (found: readonly WordMatch[], left: number, right: number) =>
	found[right].end - found[left].start;

/**
 * Runs of `found` that hold every query word, without overlap. A run that overlaps the next one
 * gives way when the next is tighter: "contains … Paragraph 30" completes before the
 * "Paragraph 30 contains" a reader searched for.
 */
function* windows(found: readonly WordMatch[], words: number): Generator<WordMatch[]> {
	let from = 0;
	for (;;) {
		let right = completion(found, from, words);
		if (right < 0) return;
		let left = shrunk(found, from, right);
		for (;;) {
			const next = completion(found, left + 1, words);
			if (next < 0) break;
			const nextLeft = shrunk(found, left + 1, next);
			if (nextLeft > right || span(found, nextLeft, next) >= span(found, left, right)) break;
			left = nextLeft;
			right = next;
		}
		yield found.slice(left, right + 1);
		from = right + 1;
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
