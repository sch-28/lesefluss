/** What laying a note out needs of a font. */
export type FontMetrics = {
	hasGlyph(codePoint: number): boolean;
	widthOf(text: string, size: number): number;
};

/** A piece of a line in one font, `x` from the line's start, in the order it is drawn left to right. */
export type PlacedRun = { font: number; text: string; x: number; width: number };

type Char = { text: string; font: number; isRtl: boolean; isSpace: boolean };

const RTL = /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u;
const SPACE = /\s/u;
// Characters any font may draw: they stay in the font of the letters around them.
const NEUTRAL = /[\s\p{P}\p{S}\p{Nd}]/u;
const JOINING = /[\p{M}\p{Cf}]/u;
// Each of these is its own place to break, as the browser breaks Chinese and Japanese.
const BREAKS_ALONE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}　-〿＀-￯]/u;

/** Each character's font: the first that has it, punctuation and marks staying with the letters before them. */
function charsOf(line: string, fonts: readonly FontMetrics[]): Char[] {
	let current = 0;
	return Array.from(line, (text) => {
		const code = text.codePointAt(0) ?? 0;
		const isSpace = SPACE.test(text);
		const keeps =
			JOINING.test(text) || (NEUTRAL.test(text) && fonts[current]?.hasGlyph(code) !== false);
		if (!keeps) {
			const found = fonts.findIndex((font) => font.hasGlyph(code));
			if (found >= 0) current = found;
		}
		return { text, font: current, isRtl: RTL.test(text), isSpace };
	});
}

/** Where a line may break: after a run of spaces, and around each Chinese or Japanese character. */
function tokensOf(chars: Char[]): Char[][] {
	const tokens: Char[][] = [];
	let token: Char[] = [];
	chars.forEach((char, i) => {
		const previous = chars[i - 1];
		const isBreak =
			token.length > 0 &&
			((previous?.isSpace && !char.isSpace) ||
				(!char.isSpace && BREAKS_ALONE.test(char.text)) ||
				(previous !== undefined && BREAKS_ALONE.test(previous.text) && !char.isSpace));
		if (isBreak) {
			tokens.push(token);
			token = [];
		}
		token.push(char);
	});
	if (token.length > 0) tokens.push(token);
	return tokens;
}

function runsOf(chars: readonly Char[]): { font: number; text: string }[] {
	const runs: { font: number; text: string }[] = [];
	for (const char of chars) {
		const last = runs[runs.length - 1];
		if (last && last.font === char.font) last.text += char.text;
		else runs.push({ font: char.font, text: char.text });
	}
	return runs;
}

/**
 * A note's words broken into lines `maxWidth` wide, as the reader's note box wraps them
 * (pre-wrap, overflow-wrap: anywhere): its own line breaks kept, spaces hanging at a line's
 * end, a word wider than the box broken anywhere. A run of right-to-left words is drawn
 * in reverse order; the font lays out each run's letters right to left itself.
 */
export function layoutNote(
	text: string,
	fonts: readonly FontMetrics[],
	size: number,
	maxWidth: number,
): PlacedRun[][] {
	const widthOf = (chars: readonly Char[]) =>
		runsOf(chars).reduce((sum, run) => sum + (fonts[run.font]?.widthOf(run.text, size) ?? 0), 0);
	const inkWidth = (chars: readonly Char[]) => {
		let end = chars.length;
		while (end > 0 && chars[end - 1].isSpace) end--;
		return widthOf(chars.slice(0, end));
	};
	const lines: Char[][] = [];
	for (const hardLine of text.replace(/\r\n?/g, "\n").split("\n")) {
		let line: Char[] = [];
		const breakLine = () => {
			lines.push(line);
			line = [];
		};
		for (const token of tokensOf(charsOf(hardLine, fonts))) {
			if (line.length > 0 && inkWidth([...line, ...token]) > maxWidth) breakLine();
			if (line.length === 0 && inkWidth(token) > maxWidth) {
				for (const char of token) {
					const isMark = /\p{M}/u.test(char.text);
					if (line.length > 0 && !isMark && inkWidth([...line, char]) > maxWidth) breakLine();
					line.push(char);
				}
				continue;
			}
			line.push(...token);
		}
		breakLine();
	}
	return lines.map((line) => placed(trimEnd(line), fonts, size));
}

function trimEnd(chars: Char[]): Char[] {
	let end = chars.length;
	while (end > 0 && chars[end - 1].isSpace) end--;
	return chars.slice(0, end);
}

/** A space or a mark between two right-to-left letters reads right to left with them. */
function directionsOf(chars: readonly Char[]): boolean[] {
	const strong = chars.map((char) =>
		char.isRtl ? true : /[\p{L}\p{Nd}]/u.test(char.text) ? false : null,
	);
	return strong.map((value, i) => {
		if (value !== null) return value;
		const before = strong
			.slice(0, i)
			.reverse()
			.find((s) => s !== null);
		const after = strong.slice(i + 1).find((s) => s !== null);
		return before === true && after === true;
	});
}

function placed(chars: Char[], fonts: readonly FontMetrics[], size: number): PlacedRun[] {
	const rtl = directionsOf(chars);
	const ordered: { font: number; text: string }[] = [];
	let i = 0;
	while (i < chars.length) {
		let end = i;
		while (end < chars.length && rtl[end] === rtl[i]) end++;
		const runs = runsOf(chars.slice(i, end));
		ordered.push(...(rtl[i] ? runs.reverse() : runs));
		i = end;
	}
	let x = 0;
	return ordered.map((run) => {
		const width = fonts[run.font]?.widthOf(run.text, size) ?? 0;
		const at = { ...run, x, width };
		x += width;
		return at;
	});
}
