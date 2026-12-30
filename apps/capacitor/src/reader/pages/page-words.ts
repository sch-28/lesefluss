import type { TokenizerVersion } from "@lesefluss/core";
import { fold, wordsOf } from "@/services/page-maps/build";
import { glyphsOf } from "./glyph-advances";
import type { PageLine, PageRect, PageRun } from "./page-content";
import { align, linkSplitWords } from "./word-align";

/**
 * A word as the page shows it: a run of text between spaces, with a word hyphenated
 * across a line break joined as the import joins it. Its boxes are on the unturned page.
 */
export type PageWord = {
	text: string;
	/** One box per line the word is on. */
	rects: PageRect[];
	/** The book's words it holds, counted from the page's first as the import counts them: [start, end). */
	nth: { start: number; end: number };
	/** The book word it starts with, or null where the page's text is not found in the book's. */
	book: number | null;
};

/** The book's words from the one a page is linked to, `start`, on. */
export type BookSlice = { start: number; words: readonly string[] };

/** A word joined from a line ending in a hyphen, as the import joins it. */
const CONTINUES = /^[a-z]/;

type Box = { x0: number; x1: number; y0: number; y1: number };

/** A line's words with a box each, the run's width shared out by its characters' advances. */
function wordsOfLine(line: PageLine): { text: string; box: Box }[] {
	const runs: readonly PageRun[] = line.runs?.length
		? line.runs
		: [{ text: line.text, rect: { x: 0, y: line.top, width: 1, height: line.bottom - line.top } }];
	const words: { text: string; box: Box }[] = [];
	let text = "";
	let box: Box | null = null;
	const close = () => {
		if (text && box) words.push({ text, box });
		text = "";
		box = null;
	};
	for (const run of runs) {
		if (run.spaced) close();
		const chars = [...run.text];
		const glyphs = glyphsOf(run, chars);
		chars.forEach((char, i) => {
			if (/\s/.test(char)) {
				close();
				return;
			}
			const { x0, width } = glyphs[i];
			const glyph = { x0, x1: x0 + width, y0: run.rect.y, y1: run.rect.y + run.rect.height };
			text += char;
			box = box
				? {
						x0: Math.min(box.x0, glyph.x0),
						x1: Math.max(box.x1, glyph.x1),
						y0: Math.min(box.y0, glyph.y0),
						y1: Math.max(box.y1, glyph.y1),
					}
				: glyph;
		});
	}
	close();
	return words;
}

const rectOf = ({ x0, x1, y0, y1 }: Box): PageRect => ({
	x: x0,
	y: y0,
	width: x1 - x0,
	height: y1 - y0,
});

/** The page's words, top line first, each linked to its book word where `book` has it. */
export function pageWordsOf(
	lines: readonly PageLine[],
	version: TokenizerVersion,
	book: BookSlice | null = null,
): PageWord[] {
	const shown: { text: string; rects: PageRect[] }[] = [];
	for (const line of lines) {
		const words = wordsOfLine(line);
		const last = shown.at(-1);
		const first = words[0];
		if (last && first && last.text.endsWith("-") && CONTINUES.test(line.text)) {
			last.text = `${last.text.slice(0, -1)}${first.text}`;
			last.rects.push(rectOf(first.box));
			words.shift();
		}
		for (const word of words) shown.push({ text: word.text, rects: [rectOf(word.box)] });
	}
	const tokens = shown.map((word) => wordsOf(word.text, version).map(fold));
	const flat = tokens.flat();
	const folded = book?.words.map(fold);
	const linked = folded ? linkSplitWords(flat, folded, align(flat, folded)) : null;
	let nth = 0;
	return shown.map((word, i) => {
		const start = nth;
		nth += tokens[i].length;
		let match: number | null = null;
		for (let k = start; k < nth && match === null; k++) match = linked?.[k] ?? null;
		return {
			text: word.text,
			rects: word.rects,
			nth: { start, end: nth },
			book: match === null || !book ? null : book.start + match,
		};
	});
}

/** The page's text from word `start` to `end`, as the page shows it. */
export const textOfWords = (words: readonly PageWord[], start: number, end: number) =>
	words
		.slice(start, end + 1)
		.map((word) => word.text)
		.join(" ");
