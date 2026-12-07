import type { Block, BlockKind, BookMarkup, Mark, MarkType } from "@lesefluss/core";
import { WordIndex } from "@lesefluss/core";
import type { Reference } from "./reference";

/** Zero-width characters a reader never sees: soft hyphen, zero-width space and joiners, word joiner, BOM. */
const INVISIBLE = /[­​-‍⁠﻿]/;
const SPACE = /\s/;

export interface Place {
	/** The spine file, or "" for the converted text. */
	section: string;
	/** A short stretch of reference text around the place. */
	near: string;
}

function sectionAt(ref: Reference, at: number): string {
	let href = "";
	for (const s of ref.sections) {
		if (s.start > at) break;
		href = s.href;
	}
	return href;
}

function nearText(text: string, at: number, end = at + 1): string {
	return text
		.slice(Math.max(0, at - 30), Math.min(text.length, end + 30))
		.replace(/\s+/g, " ")
		.trim();
}

/** Visible characters (code points) with the index each starts at. */
function visibleChars(text: string): { chars: string[]; at: number[] } {
	const chars: string[] = [];
	const at: number[] = [];
	for (let i = 0; i < text.length; ) {
		const ch = String.fromCodePoint(text.codePointAt(i) ?? 0);
		if (!SPACE.test(ch) && !INVISIBLE.test(ch)) {
			chars.push(ch);
			at.push(i);
		}
		i += ch.length;
	}
	return { chars, at };
}

export interface CharLoss {
	total: number;
	lost: number;
	/** Up to 20 lost stretches. */
	samples: (Place & { text: string })[];
}

/**
 * Every visible reference character must appear, in order, in the output.
 * Whitespace is left out here on purpose: where words break is the separate
 * word-boundary metric, so a lost space is never hidden behind a kept letter.
 * A reference character counts as kept where it and the `probe` characters
 * after it come next in the output (output-only text is skipped), so one
 * shared letter never hides a lost word; the count is an estimate for long
 * losses.
 */
export function charLoss(
	ref: Reference,
	out: string,
	probe = 12,
	window = 20000,
	lossWindow = 1000,
): CharLoss {
	const r = visibleChars(ref.text);
	const o = visibleChars(out).chars;
	const samples: CharLoss["samples"] = [];
	const record = (from: number, to: number) => {
		if (samples.length >= 20) return;
		const at = r.at[from];
		const until = to < r.at.length ? r.at[to] : ref.text.length;
		samples.push({
			section: sectionAt(ref, at),
			text: ref.text.slice(at, Math.min(until, at + 80)).trim(),
			near: nearText(ref.text, at, until),
		});
	};
	const commonRun = (i: number, j: number) => {
		let n = 0;
		while (i + n < r.chars.length && j + n < o.length && r.chars[i + n] === o[j + n]) n++;
		return n;
	};
	let lost = 0;
	let i = 0;
	let j = 0;
	while (i < r.chars.length) {
		const run = commonRun(i, j);
		if (run > 0) {
			// A short run is taken as kept unless the text it starts reappears further on,
			// which makes it a coincidence before output-only text.
			const later =
				run >= probe || i + run === r.chars.length
					? -1
					: findRun(o, r.chars.slice(i, i + probe), j + 1, j + window);
			if (later < 0) {
				i += run;
				j += run;
			} else j = later;
			continue;
		}
		let skipped = 1;
		let next = j;
		for (let di = 0; di <= lossWindow && i + di < r.chars.length; di++) {
			const at = findRun(o, r.chars.slice(i + di, i + di + probe), j, j + window);
			if (at >= 0) {
				skipped = di;
				next = at;
				break;
			}
		}
		if (skipped > 0) {
			record(i, i + skipped);
			lost += skipped;
		}
		i += skipped;
		j = next;
	}
	return { total: r.chars.length, lost, samples };
}

function findRun(hay: string[], key: string[], from: number, to: number): number {
	const end = Math.min(hay.length - key.length, to);
	outer: for (let s = from; s <= end; s++) {
		for (let k = 0; k < key.length; k++) if (hay[s + k] !== key[k]) continue outer;
		return s;
	}
	return -1;
}

export interface WordMismatch extends Place {
	kind: "glued" | "split" | "changed";
	expected: string[];
	got: string[];
}

function words(text: string): { words: string[]; at: number[] } {
	const index = WordIndex.build(text, 2);
	const entries = index.listEntries();
	return { words: entries.map((e) => e.word), at: entries.map((_, w) => index.charOf(w)) };
}

/**
 * The tokenizer-v2 word list of the output must equal the reference's: a
 * block end or `<br>` the importer collapsed glues two words, a space it
 * invented splits one.
 */
export function wordBoundaries(
	ref: Reference,
	out: string,
	limit = 20,
): { total: number; mismatches: WordMismatch[] } {
	const r = words(ref.text);
	const o = words(out).words;
	const mismatches: WordMismatch[] = [];
	const report = (kind: WordMismatch["kind"], i: number, di: number, j: number, dj: number) => {
		if (mismatches.length >= limit) return;
		const at = r.at[Math.min(i, r.at.length - 1)] ?? 0;
		mismatches.push({
			kind,
			expected: r.words.slice(i, i + di),
			got: o.slice(j, j + dj),
			section: sectionAt(ref, at),
			near: nearText(ref.text, at),
		});
	};
	let i = 0;
	let j = 0;
	while (i < r.words.length && j < o.length) {
		if (r.words[i] === o[j]) {
			i++;
			j++;
			continue;
		}
		const glued = joinedMatch(r.words, i, o[j]);
		if (glued > 1) {
			report("glued", i, glued, j, 1);
			i += glued;
			j++;
			continue;
		}
		const split = joinedMatch(o, j, r.words[i]);
		if (split > 1) {
			report("split", i, 1, j, split);
			i++;
			j += split;
			continue;
		}
		const [di, dj] = resync(r.words, i, o, j);
		report("changed", i, di, j, dj);
		i += di;
		j += dj;
	}
	if (i < r.words.length) report("changed", i, r.words.length - i, j, 0);
	else if (j < o.length) report("changed", i, 0, j, o.length - j);
	return { total: r.words.length, mismatches };
}

/** How many of `list` from `from` concatenate to exactly `word`; 0 when none do. */
function joinedMatch(list: string[], from: number, word: string): number {
	let acc = "";
	for (let k = from; k < list.length && k - from < 8; k++) {
		acc += list[k];
		if (acc === word) return k - from + 1;
		if (!word.startsWith(acc)) return 0;
	}
	return 0;
}

/** The smallest skip on each side after which two words in a row agree again. */
function resync(a: string[], i: number, b: string[], j: number, span = 40): [number, number] {
	for (let total = 1; total <= 2 * span; total++) {
		for (let di = 0; di <= Math.min(total, span); di++) {
			const dj = total - di;
			if (dj > span) continue;
			const x = i + di;
			const y = j + dj;
			if (x >= a.length || y >= b.length) continue;
			if (a[x] === b[y] && (x + 1 >= a.length || y + 1 >= b.length || a[x + 1] === b[y + 1]))
				return [di, dj];
		}
	}
	return [a.length - i, b.length - j];
}

/**
 * One styled run a fixture promises: `text` (its `nth` occurrence in the
 * converted text) is covered by a mark of type `mark`, or lies inside a
 * block of kind `block`. With `absent`, it must not be.
 */
export interface RunExpectation {
	text: string;
	nth?: number;
	mark?: MarkType;
	block?: BlockKind;
	indent?: 1 | 2 | 3;
	align?: "left" | "center" | "right" | "justify";
	writingMode?: "vertical-rl" | "vertical-lr";
	absent?: boolean;
	/** Only a computed-style import can meet it (CSS the declared styles skip, such as `epub|type` selectors). */
	computedOnly?: boolean;
}

function flatBlocks(blocks: Block[], out: Block[] = []): Block[] {
	for (const b of blocks) {
		out.push(b);
		if (b.children) flatBlocks(b.children, out);
	}
	return out;
}

function describe(e: RunExpectation): string {
	const what = e.mark
		? `mark ${e.mark}`
		: `block ${e.block}${e.indent ? ` indent ${e.indent}` : ""}${e.align ? ` align ${e.align}` : ""}${e.writingMode ? ` ${e.writingMode}` : ""}`;
	return `${e.absent ? "no " : ""}${what} on "${e.text}"${e.nth ? ` (occurrence ${e.nth + 1})` : ""}`;
}

function nthIndex(text: string, needle: string, nth: number): number {
	let at = -1;
	for (let k = 0; k <= nth; k++) {
		at = text.indexOf(needle, at + 1);
		if (at < 0) return -1;
	}
	return at;
}

/** The expectations the converted text and markup break, each as a sentence naming its place. */
export function missingRuns(
	expectations: RunExpectation[],
	text: string,
	markup: BookMarkup | null | undefined,
): string[] {
	const marks: Mark[] = markup?.marks ?? [];
	const blocks = flatBlocks(markup?.blocks ?? []);
	const failures: string[] = [];
	for (const e of expectations) {
		const start = nthIndex(text, e.text, e.nth ?? 0);
		if (start < 0) {
			failures.push(`${describe(e)}: text not found`);
			continue;
		}
		const end = start + e.text.length;
		const covers = (r: { start: number; end: number }) => r.start <= start && r.end >= end;
		const present = e.mark
			? marks.some((m) => m.type === e.mark && covers(m))
			: blocks.some(
					(b) =>
						b.kind === e.block &&
						covers(b) &&
						(e.indent === undefined || (b.kind === "verseLine" && b.indent === e.indent)) &&
						(e.align === undefined || b.align === e.align) &&
						(e.writingMode === undefined || b.writingMode === e.writingMode),
				);
		if (present === Boolean(e.absent))
			failures.push(`${describe(e)} at offset ${start} near "${nearText(text, start, end)}"`);
	}
	return failures;
}

/** Annotations of the reference the ruby marks do not carry, in order. */
export function rubyLoss(ref: Reference, markup: BookMarkup | null | undefined): string[] {
	const got = (markup?.marks ?? [])
		.filter((m): m is Extract<Mark, { type: "ruby" }> => m.type === "ruby")
		.sort((a, b) => a.start - b.start)
		.map((m) => m.text);
	const lost: string[] = [];
	let j = 0;
	for (const annotation of ref.ruby) {
		const at = got.indexOf(annotation, j);
		if (at < 0) lost.push(annotation);
		else j = at + 1;
	}
	return lost;
}

export function markCounts(
	markup: BookMarkup | null | undefined,
): Partial<Record<MarkType, number>> {
	const counts: Partial<Record<MarkType, number>> = {};
	for (const m of markup?.marks ?? []) counts[m.type] = (counts[m.type] ?? 0) + 1;
	return counts;
}
