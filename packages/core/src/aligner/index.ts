import { type EqualRun, MAX_EQUAL_RUNS } from "../book-revisions";
import { approximate, type TokenizerVersion, tokenizerVersionOf, v1Spelling } from "../tokenizer";
import { WordIndex } from "../word-index";

/**
 * Word alignment between two texts of one book: the equal runs a revision map
 * is made of, or a refusal when the texts are too different to map.
 *
 * Pure and synchronous. Deterministic for the same input on every platform
 * (no Intl, no locale, no hashing with random seeds). A whole book takes
 * seconds, so a UI caller runs it in a Web Worker; see the perf test.
 */

export interface AlignText {
	text: string;
	/** The tokenizer the text's stored word positions were counted with. */
	tokenizerVersion?: number | null;
}

export interface AlignOptions {
	/** Share of the shorter text that must sit in trusted runs. Default 0.5. */
	minSharedFraction?: number;
}

export interface AlignStats {
	wordsA: number;
	wordsB: number;
	matched: number;
	/** Matched words in runs long enough to be no coincidence. */
	trusted: number;
	sharedFraction: number;
	/** Trusted words over the longer text: low when one side is a fragment of the other. */
	longerFraction: number;
}

export type AlignRefusal = "empty" | "too-different" | "too-fragmented";

export type AlignResult =
	| { ok: true; runs: EqualRun[]; stats: AlignStats }
	| { ok: false; reason: AlignRefusal; message: string; stats: AlignStats };

export const DEFAULT_MIN_SHARED_FRACTION = 0.5;
/** Below this, one text is a fragment of the other (a truncated import), not a revision of it. */
const MIN_LONGER_FRACTION = 0.25;

/** Unrelated prose still shares "the", "of a" and the like; a run this long rarely happens by chance. */
const TRUSTED_RUN_LENGTH = 4;
/** Below this many words a text has no long runs to speak of, so every match counts. */
const SHORT_TEXT_WORDS = 100;
const WORD_DP_MAX_CELLS = 250_000;
const CHAR_DP_MAX_CELLS = 1_000_000;
const NGRAM = 3;
const LETTER_OR_DIGIT = /^[\p{L}\p{N}]$/u;
const NON_LATIN_LETTER = /(?=\p{L})\P{Script=Latin}/u;

export function alignTexts(a: AlignText, b: AlignText, options: AlignOptions = {}): AlignResult {
	return alignWordLists(wordsOf(a), wordsOf(b), options);
}

function wordsOf({ text, tokenizerVersion }: AlignText): string[] {
	const version: TokenizerVersion = tokenizerVersionOf(tokenizerVersion);
	return WordIndex.build(text, version)
		.listEntries()
		.map((entry) => entry.word);
}

export function alignWordLists(
	a: readonly string[],
	b: readonly string[],
	options: AlignOptions = {},
): AlignResult {
	const minShared = options.minSharedFraction ?? DEFAULT_MIN_SHARED_FRACTION;
	const foldedA = a.map(fold);
	const foldedB = b.map(fold);
	const { idsA, idsB, vocabulary } = intern(foldedA, foldedB);

	const matchOf = new Int32Array(a.length).fill(-1);
	matchWords(idsA, idsB, vocabulary, matchOf);
	refineByCharacters(foldedA, foldedB, matchOf);

	const runs = runsOf(matchOf);
	const stats = statsOf(a.length, b.length, runs);
	if (a.length === 0 && b.length === 0) return { ok: true, runs, stats };
	if (a.length === 0 || b.length === 0) {
		return { ok: false, reason: "empty", message: "One of the texts has no words.", stats };
	}
	if (stats.sharedFraction < minShared) {
		const percent = Math.round(stats.sharedFraction * 100);
		return {
			ok: false,
			reason: "too-different",
			message: `Only ${percent}% of the text lines up; this looks like a different text.`,
			stats,
		};
	}
	if (stats.longerFraction < MIN_LONGER_FRACTION) {
		const percent = Math.round(stats.longerFraction * 100);
		return {
			ok: false,
			reason: "too-different",
			message: `Only ${percent}% of the longer text lines up; one text looks cut short.`,
			stats,
		};
	}
	if (runs.length > MAX_EQUAL_RUNS) {
		return {
			ok: false,
			reason: "too-fragmented",
			message: `The texts differ in too many places to map (${runs.length} runs).`,
			stats,
		};
	}
	return { ok: true, runs, stats };
}

/**
 * Both tokenizers' words compare on the v1 fold, so a v1 text aligns with its
 * v2 re-import: v1 stores `approximate`'s spelling, which drops letters it has
 * no form for ("Việt" is "Vit"). A word with a letter of another script keeps
 * the letters `approximate` drops, or every Cyrillic, Greek or CJK word would
 * be equal.
 */
function fold(word: string): string {
	if (!NON_LATIN_LETTER.test(word)) return v1Spelling(word);
	let kept = "";
	for (const ch of word) {
		const folded = approximate(ch.codePointAt(0) ?? 0);
		kept += folded === "" && LETTER_OR_DIGIT.test(ch) ? ch : folded;
	}
	return kept;
}

function intern(a: readonly string[], b: readonly string[]) {
	const ids = new Map<string, number>();
	const idOf = (word: string) => {
		let id = ids.get(word);
		if (id === undefined) {
			id = ids.size;
			ids.set(word, id);
		}
		return id;
	};
	const idsA = Int32Array.from(a, idOf);
	const idsB = Int32Array.from(b, idOf);
	return { idsA, idsB, vocabulary: ids.size };
}

type Segment = [aStart: number, aEnd: number, bStart: number, bEnd: number];

/**
 * Patience-style diff: common ends are stripped, small middles get an exact
 * LCS, big ones are split at words that occur once on each side (then at
 * unique 3-grams) and the pieces are aligned in turn. A big middle without any
 * anchor stays unmatched rather than paying for an LCS over it.
 */
function matchWords(
	idsA: Int32Array,
	idsB: Int32Array,
	vocabulary: number,
	matchOf: Int32Array,
): void {
	const anchors = anchorFinder(idsA, idsB, vocabulary);
	const stack: Segment[] = [[0, idsA.length, 0, idsB.length]];
	for (let segment = stack.pop(); segment; segment = stack.pop()) {
		let [a0, a1, b0, b1] = segment;
		while (a0 < a1 && b0 < b1 && idsA[a0] === idsB[b0]) matchOf[a0++] = b0++;
		while (a0 < a1 && b0 < b1 && idsA[a1 - 1] === idsB[b1 - 1]) matchOf[--a1] = --b1;
		if (a0 === a1 || b0 === b1) continue;

		if ((a1 - a0) * (b1 - b0) <= WORD_DP_MAX_CELLS) {
			lcs(idsA, a0, a1, idsB, b0, b1, (i, j) => {
				matchOf[i] = j;
			});
			continue;
		}
		const found = anchors.uniqueWords(a0, a1, b0, b1) ?? anchors.uniqueNgrams(a0, a1, b0, b1);
		if (!found) continue;
		let prevA = a0;
		let prevB = b0;
		for (const [i, j, length] of found) {
			stack.push([prevA, i, prevB, j]);
			for (let k = 0; k < length; k++) matchOf[i + k] = j + k;
			prevA = i + length;
			prevB = j + length;
		}
		stack.push([prevA, a1, prevB, b1]);
	}
}

type Anchor = [a: number, b: number, length: number];

function anchorFinder(idsA: Int32Array, idsB: Int32Array, vocabulary: number) {
	const countA = new Int32Array(vocabulary);
	const countB = new Int32Array(vocabulary);
	const posB = new Int32Array(vocabulary);

	function uniqueWords(a0: number, a1: number, b0: number, b1: number): Anchor[] | null {
		for (let i = a0; i < a1; i++) countA[idsA[i]]++;
		for (let j = b0; j < b1; j++) {
			const id = idsB[j];
			countB[id]++;
			posB[id] = j;
		}
		const candidates: Anchor[] = [];
		for (let i = a0; i < a1; i++) {
			const id = idsA[i];
			if (countA[id] === 1 && countB[id] === 1) candidates.push([i, posB[id], 1]);
		}
		for (let i = a0; i < a1; i++) countA[idsA[i]] = 0;
		for (let j = b0; j < b1; j++) countB[idsB[j]] = 0;
		return candidates.length > 0 ? longestIncreasing(candidates) : null;
	}

	function uniqueNgrams(a0: number, a1: number, b0: number, b1: number): Anchor[] | null {
		const key = (ids: Int32Array, at: number) => `${ids[at]},${ids[at + 1]},${ids[at + 2]}`;
		const inA = new Map<string, number>();
		for (let i = a0; i + NGRAM <= a1; i++) {
			const k = key(idsA, i);
			inA.set(k, inA.has(k) ? -1 : i);
		}
		const inB = new Map<string, number>();
		for (let j = b0; j + NGRAM <= b1; j++) {
			const k = key(idsB, j);
			if (inA.has(k)) inB.set(k, inB.has(k) ? -1 : j);
		}
		const candidates: Anchor[] = [];
		for (const [k, i] of inA) {
			const j = inB.get(k);
			if (i >= 0 && j !== undefined && j >= 0) candidates.push([i, j, NGRAM]);
		}
		if (candidates.length === 0) return null;
		candidates.sort((x, y) => x[0] - y[0]);
		return nonOverlapping(longestIncreasing(candidates));
	}

	return { uniqueWords, uniqueNgrams };
}

/** Longest chain of anchors increasing in both texts; input sorted by A. */
function longestIncreasing(anchors: Anchor[]): Anchor[] {
	const tails: number[] = [];
	const previous = new Int32Array(anchors.length);
	for (let k = 0; k < anchors.length; k++) {
		const b = anchors[k][1];
		let lo = 0;
		let hi = tails.length;
		while (lo < hi) {
			const mid = (lo + hi) >> 1;
			if (anchors[tails[mid]][1] < b) lo = mid + 1;
			else hi = mid;
		}
		previous[k] = lo > 0 ? tails[lo - 1] : -1;
		tails[lo] = k;
	}
	const chain: Anchor[] = [];
	for (let k = tails.length > 0 ? tails[tails.length - 1] : -1; k >= 0; k = previous[k]) {
		chain.push(anchors[k]);
	}
	return chain.reverse();
}

function nonOverlapping(chain: Anchor[]): Anchor[] {
	const kept: Anchor[] = [];
	let endA = -1;
	let endB = -1;
	for (const anchor of chain) {
		if (anchor[0] < endA || anchor[1] < endB) continue;
		kept.push(anchor);
		endA = anchor[0] + anchor[2];
		endB = anchor[1] + anchor[2];
	}
	return kept;
}

/** Exact LCS by table; ties keep the earliest pairing so the result is stable. */
function lcs(
	x: ArrayLike<number>,
	x0: number,
	x1: number,
	y: ArrayLike<number>,
	y0: number,
	y1: number,
	pair: (i: number, j: number) => void,
): void {
	const n = x1 - x0;
	const m = y1 - y0;
	const width = m + 1;
	const table = new Int32Array((n + 1) * width);
	for (let i = n - 1; i >= 0; i--) {
		for (let j = m - 1; j >= 0; j--) {
			const at = i * width + j;
			table[at] =
				x[x0 + i] === y[y0 + j]
					? table[at + width + 1] + 1
					: Math.max(table[at + width], table[at + 1]);
		}
	}
	let i = 0;
	let j = 0;
	while (i < n && j < m) {
		if (x[x0 + i] === y[y0 + j]) {
			pair(x0 + i++, y0 + j++);
		} else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) {
			i++;
		} else {
			j++;
		}
	}
}

/**
 * Words the word diff left unmatched between two matched ones are compared
 * character by character. That pairs words a re-import split, glued or
 * re-punctuated: "right,and" in one text against "right," "and" in the other.
 * A pair needs at least half of the longer word's characters in common.
 */
function refineByCharacters(a: readonly string[], b: readonly string[], matchOf: Int32Array): void {
	let lastA = -1;
	let lastB = -1;
	for (let i = 0; i <= a.length; i++) {
		const j = i < a.length ? matchOf[i] : b.length;
		if (j < 0) continue;
		if (i - lastA > 1 && j - lastB > 1) refineGap(a, lastA + 1, i, b, lastB + 1, j, matchOf);
		lastA = i;
		lastB = j;
	}
}

function refineGap(
	a: readonly string[],
	a0: number,
	a1: number,
	b: readonly string[],
	b0: number,
	b1: number,
	matchOf: Int32Array,
): void {
	const left = charsOf(a, a0, a1, -1);
	const right = charsOf(b, b0, b1, -2);
	if (left.codes.length * right.codes.length > CHAR_DP_MAX_CELLS) return;

	const shared = new Map<number, Map<number, number>>();
	lcs(left.codes, 0, left.codes.length, right.codes, 0, right.codes.length, (i, j) => {
		const wordA = left.owner[i];
		let counts = shared.get(wordA);
		if (!counts) {
			counts = new Map();
			shared.set(wordA, counts);
		}
		const wordB = right.owner[j];
		counts.set(wordB, (counts.get(wordB) ?? 0) + 1);
	});

	let lastB = b0 - 1;
	for (let i = a0; i < a1; i++) {
		let best = -1;
		let bestCount = 0;
		for (const [j, count] of shared.get(i) ?? []) {
			if (j > lastB && (count > bestCount || (count === bestCount && j < best))) {
				best = j;
				bestCount = count;
			}
		}
		if (best < 0 || bestCount * 2 < Math.max(a[i].length, b[best].length)) continue;
		matchOf[i] = best;
		lastB = best;
	}
}

/** Words joined by a separator code that never matches the other side's. */
function charsOf(words: readonly string[], from: number, to: number, separator: number) {
	const codes: number[] = [];
	const owner: number[] = [];
	for (let w = from; w < to; w++) {
		if (w > from) {
			codes.push(separator);
			owner.push(-1);
		}
		const word = words[w];
		for (let c = 0; c < word.length; c++) {
			codes.push(word.charCodeAt(c));
			owner.push(w);
		}
	}
	return { codes, owner };
}

function runsOf(matchOf: Int32Array): EqualRun[] {
	const runs: EqualRun[] = [];
	let current: EqualRun | null = null;
	for (let i = 0; i < matchOf.length; i++) {
		const j = matchOf[i];
		if (j < 0) continue;
		if (current && current.from + current.length === i && current.to + current.length === j) {
			current.length++;
		} else {
			current = { from: i, to: j, length: 1 };
			runs.push(current);
		}
	}
	return runs;
}

function statsOf(wordsA: number, wordsB: number, runs: readonly EqualRun[]): AlignStats {
	const shorter = Math.min(wordsA, wordsB);
	const longer = Math.max(wordsA, wordsB);
	const minRun = shorter < SHORT_TEXT_WORDS ? 1 : TRUSTED_RUN_LENGTH;
	let matched = 0;
	let trusted = 0;
	for (const run of runs) {
		matched += run.length;
		if (run.length >= minRun) trusted += run.length;
	}
	return {
		wordsA,
		wordsB,
		matched,
		trusted,
		sharedFraction: shorter === 0 ? 1 : trusted / shorter,
		longerFraction: longer === 0 ? 1 : trusted / longer,
	};
}
