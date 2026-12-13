import type { Marked } from "./marked";

/** One code point folded as the index's `unicode61 remove_diacritics 2` folds it. */
function fold(char: string): string {
	return char.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/** `text` folded, and for each folded unit the index of the code point it came from in `text`. */
function folded(text: string): { value: string; origin: number[] } {
	let value = "";
	const origin: number[] = [];
	let at = 0;
	for (const char of text) {
		const f = fold(char);
		value += f;
		for (let i = 0; i < f.length; i++) origin.push(at);
		at += char.length;
	}
	origin.push(text.length);
	return { value, origin };
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The words of `tokens` in `text`, as the index matches them: case and accents
 * ignored, whole words, the last word of the last token as the start of a word, marked whole.
 */
export function markTokens(text: string, tokens: readonly string[]): Marked {
	const parts = tokens.flatMap((token, t) => {
		const words = fold(token)
			.split(/[^\p{L}\p{N}]+/u)
			.filter(Boolean);
		return words.map((word, w) => ({
			word,
			isPrefix: t === tokens.length - 1 && w === words.length - 1,
		}));
	});
	if (parts.length === 0) return { text, matches: [] };
	const pattern = parts
		.map(
			({ word, isPrefix }) =>
				`(?<![\\p{L}\\p{N}])${escapeRegExp(word)}${isPrefix ? "[\\p{L}\\p{N}]*" : "(?![\\p{L}\\p{N}])"}`,
		)
		.join("|");
	const { value, origin } = folded(text);
	const matches: [number, number][] = [];
	for (const m of value.matchAll(new RegExp(pattern, "gu"))) {
		const start = origin[m.index];
		const lastFrom = origin[m.index + m[0].length - 1];
		if (start === undefined || lastFrom === undefined) continue;
		const lastWidth = (text.codePointAt(lastFrom) ?? 0) > 0xffff ? 2 : 1;
		matches.push([start, lastFrom + lastWidth]);
	}
	return { text, matches };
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
