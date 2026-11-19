import { WordIndex } from "@lesefluss/core";
import { FLAG_NAMES } from "./canonical";

/** Invisible characters whose loss loses nothing a reader sees: soft hyphen, zero-width space/joiners, BOM. */
const INVISIBLE = /[\u00ad\u200b-\u200d\u2060\ufeff]/g;

export function comparable(s: string): string {
	return s.replace(INVISIBLE, "").replace(/\s+/g, "");
}

export type Alignment = {
	/** For each reference char, its index in the output, or -1 when lost. */
	map: Int32Array;
	lost: number;
	/** Up to 20 lost stretches, for the report. */
	samples: string[];
};

/**
 * Aligns the reference into the output as a subsequence. Exact when nothing is
 * lost; otherwise it resynchronises on the next `probe` reference characters
 * within `window` output characters, so lost counts are an estimate.
 */
export function align(ref: string, out: string, probe = 12, window = 20000): Alignment {
	const map = new Int32Array(ref.length).fill(-1);
	let j = 0;
	let lost = 0;
	const samples: string[] = [];
	let lostStart = -1;
	const closeLost = (i: number) => {
		if (lostStart >= 0 && samples.length < 20)
			samples.push(ref.slice(lostStart, Math.min(i, lostStart + 80)));
		lostStart = -1;
	};
	for (let i = 0; i < ref.length; i++) {
		if (j < out.length && ref[i] === out[j]) {
			closeLost(i);
			map[i] = j++;
			continue;
		}
		const key = ref.slice(i, i + probe);
		const at = out.slice(j, j + window + probe).indexOf(key);
		if (at >= 0) {
			closeLost(i);
			j += at;
			map[i] = j++;
			continue;
		}
		lost++;
		if (lostStart < 0) lostStart = i;
	}
	closeLost(ref.length);
	return { map, lost, samples };
}

export type StylePreservation = Record<
	(typeof FLAG_NAMES)[number],
	{ ref: number; kept: number }
> & { total: { ref: number; kept: number }; added: number };

/** Per flag: of the reference characters carrying it, how many carry it in the output too. */
export function stylePreservation(
	refFlags: Uint8Array,
	outFlags: Uint8Array,
	map: Int32Array,
): StylePreservation {
	const result = { total: { ref: 0, kept: 0 }, added: 0 } as StylePreservation;
	for (const name of FLAG_NAMES) result[name] = { ref: 0, kept: 0 };
	for (let i = 0; i < refFlags.length; i++) {
		const r = refFlags[i];
		const o = map[i] >= 0 ? outFlags[map[i]] : 0;
		FLAG_NAMES.forEach((name, bit) => {
			const mask = 1 << bit;
			if (r & mask) {
				result[name].ref++;
				result.total.ref++;
				if (o & mask) {
					result[name].kept++;
					result.total.kept++;
				}
			} else if (o & mask) {
				result.added++;
			}
		});
	}
	return result;
}

export type SymbolCoverage = {
	counted: number;
	/** Inside a v2 word as itself. */
	kept: number;
	/** Inside a v2 word's source span but folded to another character. */
	folded: Record<string, number>;
	/** Outside every v2 word. */
	dropped: Record<string, number>;
};

const COUNTED = /[\p{L}\p{N}\p{S}]/u;
const hex = (ch: string) =>
	`U+${(ch.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")} ${ch}`;

/** Which letters, digits and symbols of `text` end up inside a tokenizer-v2 word. */
export function symbolCoverage(text: string): SymbolCoverage {
	const index = WordIndex.build(text, 2);
	const entries = index.listEntries();
	return coverageOf(
		text,
		entries.map((e, w) => ({ char: index.charOf(w), word: e.word })),
	);
}

/**
 * Tokens only carry their start, so each token's source span (to the next token
 * or whitespace) is walked against its word: a character the word continues
 * with is kept, one the word replaces is folded, one past the word is dropped.
 */
export function coverageOf(text: string, tokens: { char: number; word: string }[]): SymbolCoverage {
	const result: SymbolCoverage = { counted: 0, kept: 0, folded: {}, dropped: {} };
	const bump = (bag: Record<string, number>, ch: string) => {
		const k = hex(ch);
		bag[k] = (bag[k] ?? 0) + 1;
	};
	const classify = (from: number, end: number, tokenWord: string | null) => {
		let i = from;
		let word = tokenWord;
		let j = 0;
		while (i < end) {
			const ch = String.fromCodePoint(text.codePointAt(i) ?? 0);
			if (word !== null && /\s/.test(ch)) word = null;
			if (COUNTED.test(ch)) {
				result.counted++;
				if (word?.startsWith(ch, j)) {
					result.kept++;
					j += ch.length;
				} else if (word !== null && j < word.length) {
					bump(result.folded, ch);
					j++;
				} else {
					bump(result.dropped, ch);
				}
			} else if (word !== null && j < word.length) {
				// Punctuation the tokenizer kept or folded (’ to ') takes its slot in the word either way.
				const kept = word.startsWith(ch, j);
				if (kept || !COUNTED.test(String.fromCodePoint(word.codePointAt(j) ?? 0))) {
					j += kept ? ch.length : String.fromCodePoint(word.codePointAt(j) ?? 0).length;
				}
			}
			i += ch.length;
		}
	};
	classify(0, tokens.length ? tokens[0].char : text.length, null);
	for (let w = 0; w < tokens.length; w++) {
		const end = w + 1 < tokens.length ? tokens[w + 1].char : text.length;
		classify(tokens[w].char, end, tokens[w].word);
	}
	return result;
}
