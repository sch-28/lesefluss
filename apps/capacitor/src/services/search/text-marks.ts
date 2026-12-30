import type { Marked } from "./marked";

/** Text folded as the index's `unicode61 remove_diacritics 2` folds it. */
function fold(text: string): string {
	const code = text.charCodeAt(0);
	if (text.length === 1 && code < 0x80)
		return code >= 65 && code <= 90 ? String.fromCharCode(code + 32) : text;
	return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/** Text folded, and for each folded unit the index of the code point it came from in the text. */
export type Folded = { value: string; origin: number[] };

export function folded(text: string): Folded {
	const parts: string[] = [];
	const origin: number[] = [];
	let at = 0;
	for (const char of text) {
		const f = fold(char);
		parts.push(f);
		for (let i = 0; i < f.length; i++) origin.push(at);
		at += char.length;
	}
	origin.push(text.length);
	return { value: parts.join(""), origin };
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The query's distinct tokens as the index matches them: case and accents ignored,
 * whole words, a token of several words ("don't") as those words in a row, the last
 * token as the start of a word; null without any. Each token is one capture group,
 * so a match tells which token it is.
 */
export function wordPattern(tokens: readonly string[]): { regex: RegExp; words: number } | null {
	const seen = new Set<string>();
	const alternatives = tokens.flatMap((token, t) => {
		const words = fold(token)
			.split(/[^\p{L}\p{N}]+/u)
			.filter(Boolean);
		if (words.length === 0) return [];
		const isPrefix = t === tokens.length - 1;
		const key = `${words.join(" ")}${isPrefix ? "*" : ""}`;
		if (seen.has(key)) return [];
		seen.add(key);
		const run = words.map(escapeRegExp).join("[^\\p{L}\\p{N}]+");
		return [`(?<![\\p{L}\\p{N}])(${run}${isPrefix ? "[\\p{L}\\p{N}]*" : "(?![\\p{L}\\p{N}])"})`];
	});
	if (alternatives.length === 0) return null;
	return { regex: new RegExp(alternatives.join("|"), "gu"), words: alternatives.length };
}

/** One word of the query found in the text: its `[start, end)` there and which query word it is. */
export type WordMatch = { start: number; end: number; word: number };

export function* wordMatches(
	text: string,
	{ value, origin }: Folded,
	regex: RegExp,
): Generator<WordMatch> {
	for (const m of value.matchAll(regex)) {
		const start = origin[m.index];
		const lastFrom = origin[m.index + m[0].length - 1];
		if (start === undefined || lastFrom === undefined) continue;
		const lastWidth = (text.codePointAt(lastFrom) ?? 0) > 0xffff ? 2 : 1;
		yield {
			start,
			end: lastFrom + lastWidth,
			word: m.findIndex((g, i) => i > 0 && g !== undefined) - 1,
		};
	}
}

/** The words of `tokens` in `text`, as the index matches them, marked whole. */
export function markTokens(text: string, tokens: readonly string[]): Marked {
	const pattern = wordPattern(tokens);
	if (!pattern) return { text, matches: [] };
	const matches: [number, number][] = [];
	for (const m of wordMatches(text, folded(text), pattern.regex)) matches.push([m.start, m.end]);
	return { text, matches };
}

const HEADING_MARKER = /(^|\n)#{1,6} /g;

/**
 * The text without an old importer's `# ` line markers, which the readers hide, its matches kept on their words.
 * `atLineStart` tells whether the text's first char starts a line in the book.
 */
export function withoutHeadingMarkers({ text, matches }: Marked, atLineStart: boolean): Marked {
	const cuts: [number, number][] = [];
	for (const m of text.matchAll(HEADING_MARKER)) {
		if (m.index === 0 && !m[1] && !atLineStart) continue;
		const from = m.index + m[1].length;
		cuts.push([from, m.index + m[0].length]);
	}
	if (cuts.length === 0) return { text, matches };
	const shift = (at: number) => {
		let by = 0;
		for (const [from, to] of cuts) if (to <= at) by += to - from;
		return at - by;
	};
	let out = "";
	let at = 0;
	for (const [from, to] of cuts) {
		out += text.slice(at, from);
		at = to;
	}
	out += text.slice(at);
	return { text: out, matches: matches.map(([s, e]) => [shift(s), shift(e)]) };
}

const LEAD = 40;
/** How far back a cut looks for a space; text without spaces (CJK, URLs) is cut mid-run. */
const WORD_REACH = 20;

const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;
export const SNIPPET_CHARS = 240;

/** A line around the first match, whitespace shown as single spaces, its matches kept. */
export function snippetAround(marked: Marked): Marked {
	const { text, matches } = marked;
	const first = matches[0]?.[0] ?? 0;
	let from = 0;
	if (first > LEAD) {
		const cut = first - LEAD;
		let space = cut;
		while (space > cut - WORD_REACH && space > 0 && !/\s/.test(text[space - 1] ?? "")) space--;
		from = space > 0 && /\s/.test(text[space - 1] ?? "") ? space : cut;
	}
	if (isLowSurrogate(text.charCodeAt(from))) from--;
	let to = Math.min(text.length, from + SNIPPET_CHARS);
	if (to < text.length && isLowSurrogate(text.charCodeAt(to))) to--;
	const lead = from > 0 ? "…" : "";
	const shift = lead.length - from;
	return {
		text: lead + text.slice(from, to).replace(/\s/g, " "),
		matches: matches
			.filter(([start, end]) => start >= from && end <= to)
			.map(([start, end]) => [start + shift, end + shift]),
	};
}
