import {
	type Block,
	BOOK_FORMAT_VERSION,
	type BookMarkup,
	type Heading,
	type MarkupChapter,
	type ImageAnchor as MarkupImageAnchor,
	type TextRange,
	textOffset,
} from "@lesefluss/core";
import type { Chapter, ImageAnchor, LinkRange } from "../../services/db/schema";
import { legacyLinks } from "./legacy-links";

/** What a book imported before the book format keeps beside its text. */
export type LegacyColumns = {
	chapters: readonly Chapter[];
	links: readonly LinkRange[];
	images: readonly ImageAnchor[];
};

/** The legacy reader's heading line: `#` to `######` and one space, as `getHeadingLevel` reads it. */
const HEADING_LINE = /^(#{1,6}) /;

/** `[body, bodyEnd)` is the shown text: past the `# ` marker, trimmed. */
type Paragraph = {
	start: number;
	end: number;
	body: number;
	bodyEnd: number;
	firstWord: number;
	marker: number;
	level: number;
};

/**
 * The legacy reader's paragraphs: the text split at every "\n\n", as
 * `buildParagraphIndex` splits it, each with its first word and heading level.
 */
function paragraphsOf(text: string, wordChars: Int32Array): Paragraph[] {
	const paragraphs: Paragraph[] = [];
	let word = 0;
	let start = 0;
	for (const piece of text.split("\n\n")) {
		const end = start + piece.length;
		while (word < wordChars.length && wordChars[word] < start) word++;
		const level = HEADING_LINE.exec(piece)?.[1].length ?? 0;
		const marker = level ? level + 1 : 0;
		const shown = piece.slice(marker);
		const body = start + marker + shown.length - shown.trimStart().length;
		const bodyEnd = Math.max(body, end - (shown.length - shown.trimEnd().length));
		paragraphs.push({ start, end, body, bodyEnd, firstWord: word, marker, level });
		start = end + 2;
	}
	return paragraphs;
}

/** Index of the paragraph holding `word`: the last one starting at or before it. */
function paragraphOf(paragraphs: readonly Paragraph[], word: number): number {
	let lo = 0;
	let hi = paragraphs.length - 1;
	while (lo < hi) {
		const mid = (lo + hi + 1) >> 1;
		if (paragraphs[mid].firstWord <= word) lo = mid;
		else hi = mid - 1;
	}
	return lo;
}

/**
 * Where a chapter starting at `word` begins, and the paragraph that shows its
 * TOC title, as `buildChapterHeadingMap` decides: at a paragraph's first word
 * the section opens with the paragraph, marker included; a start one word
 * before a heading paragraph is that heading's, stored early by an older
 * import. Only a chapter at a paragraph with no heading shows its title.
 */
function placeChapter(paragraphs: readonly Paragraph[], wordChars: Int32Array, word: number) {
	const at = paragraphOf(paragraphs, word);
	const paragraph = paragraphs[at];
	const next = paragraphs[at + 1];
	if (next?.level && next.firstWord === word + 1) return { start: next.start, titled: null };
	if (paragraph.firstWord !== word) return { start: wordChars[word], titled: null };
	return { start: paragraph.start, titled: paragraph.level ? null : paragraph };
}

export type LegacyMarkup = {
	markup: BookMarkup;
	/** The `# ` markers: canonical text the reader keeps but does not show. */
	hidden: TextRange[];
	/** Chapter titles shown above the paragraph starting at the offset, for chapters without a heading. */
	titles: Map<number, string>;
};

/**
 * A book without markup in the book format: a paragraph per legacy paragraph,
 * `#` lines as headings whose marker stays in the text but is hidden (the
 * render invariant keeps the DOM text equal to the book's), and the chapters,
 * links and images of the legacy columns at the words the legacy reader puts
 * them.
 */
export function legacyMarkup(
	text: string,
	wordChars: Int32Array,
	columns: LegacyColumns,
): LegacyMarkup {
	const paragraphs = paragraphsOf(text, wordChars);
	const blocks: Block[] = [];
	const headings: Heading[] = [];
	const hidden: TextRange[] = [];
	const titles = new Map<number, string>();
	for (const p of paragraphs) {
		if (p.marker) hidden.push({ start: textOffset(p.start), end: textOffset(p.start + p.marker) });
		if (p.bodyEnd <= p.body) continue;
		const range = { start: textOffset(p.body), end: textOffset(p.bodyEnd) };
		blocks.push({ kind: "paragraph", ...range });
		if (p.level) headings.push({ ...range, level: p.level as Heading["level"] });
	}

	const wordCount = wordChars.length;
	const chapters: MarkupChapter[] = columns.chapters
		.filter((c) => c.startWord >= 0 && c.startWord < wordCount)
		.map((c) => {
			const { start, titled } = placeChapter(paragraphs, wordChars, c.startWord);
			if (titled) titles.set(titled.body, c.title);
			return {
				title: c.title,
				start: textOffset(start),
				...(c.level !== undefined && { level: c.level }),
			};
		});

	const imageAnchors: MarkupImageAnchor[] = columns.images
		.filter((a) => a.word >= 0)
		.map((a) => ({
			at: textOffset(
				a.word >= wordCount ? text.length : paragraphs[paragraphOf(paragraphs, a.word)].body,
			),
			image: a.key,
			...(a.alt && { alt: a.alt }),
		}));

	return {
		markup: {
			formatVersion: BOOK_FORMAT_VERSION,
			blocks,
			marks: legacyLinks(text, wordChars, columns.links),
			headings,
			chapters,
			imageAnchors,
			pageBreaks: [],
		},
		hidden,
		titles,
	};
}
