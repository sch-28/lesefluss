/**
 * The Lesefluss book format (ADR-0006): a book is its canonical text, the word
 * stream in `content`, plus this markup, which points into the text and never
 * adds to it. Markup is fixed per (origin, content revision).
 */

/** Markup written by this build. A reader takes any version (see `parseBookMarkup`). */
export const BOOK_FORMAT_VERSION = 1;

declare const textOffsetBrand: unique symbol;

/**
 * A position in the canonical text in UTF-16 code units, the unit of JS string
 * indexing: `text.slice(start, end)` is the marked text. Never UTF-8 bytes and
 * never code points.
 */
export type TextOffset = number & { readonly [textOffsetBrand]: "TextOffset" };

/** Half-open: covers `start` up to, not including, `end`. */
export interface TextRange {
	start: TextOffset;
	end: TextOffset;
}

export const BLOCK_ALIGNS = ["left", "center", "right", "justify"] as const;
export type BlockAlign = (typeof BLOCK_ALIGNS)[number];

export const TEXT_DIRECTIONS = ["ltr", "rtl"] as const;
export type TextDirection = (typeof TEXT_DIRECTIONS)[number];

export const WRITING_MODES = ["horizontal-tb", "vertical-rl", "vertical-lr"] as const;
export type WritingMode = (typeof WRITING_MODES)[number];

interface BlockBase extends TextRange {
	align?: BlockAlign;
	dir?: TextDirection;
	writingMode?: WritingMode;
	/** BCP 47 tag. */
	lang?: string;
	/** Nested blocks, each inside this block's range. */
	children?: Block[];
}

export const VERSE_INDENTS = [1, 2, 3] as const;
export const DRAMA_PARTS = ["speaker", "speech", "direction"] as const;
export const FIGURE_ROLES = ["illustration", "photo", "diagram", "decoration", "cover"] as const;

export type Block =
	| (BlockBase & { kind: "paragraph" })
	| (BlockBase & { kind: "quote" })
	| (BlockBase & { kind: "list"; ordered?: boolean; startNumber?: number })
	| (BlockBase & { kind: "listItem"; marker?: string })
	| (BlockBase & { kind: "definitionList" })
	| (BlockBase & { kind: "definitionTerm" })
	| (BlockBase & { kind: "definitionDetails" })
	| (BlockBase & { kind: "verseGroup" })
	| (BlockBase & { kind: "verseLine"; indent?: (typeof VERSE_INDENTS)[number] })
	| (BlockBase & { kind: "drama"; part: (typeof DRAMA_PARTS)[number] })
	| (BlockBase & { kind: "epigraph" })
	| (BlockBase & { kind: "aside" })
	| (BlockBase & { kind: "preformatted" })
	| (BlockBase & { kind: "table" })
	| (BlockBase & { kind: "tableRow" })
	| (BlockBase & { kind: "tableCell"; header?: boolean; colSpan?: number; rowSpan?: number })
	| (BlockBase & { kind: "caption" })
	/** Atomic: its range is the formula's text alternative in the canonical text. */
	| (BlockBase & { kind: "math"; math: MathNode })
	| (BlockBase & {
			kind: "figure";
			role?: (typeof FIGURE_ROLES)[number];
			/** Intrinsic size in CSS px, so the box is reserved before the image decodes. */
			width?: number;
			height?: number;
	  })
	| (BlockBase & { kind: "sceneBreak" })
	| (BlockBase & { kind: "footnote"; id: string; label?: string })
	/** A source container with no better kind (`div`, `section`, `header`, `nav`, ...). */
	| (BlockBase & { kind: "generic"; tag?: string });

export type BlockKind = Block["kind"];

export type Mark =
	| (TextRange & { type: "em" })
	| (TextRange & { type: "strong" })
	| (TextRange & { type: "smallCaps" })
	| (TextRange & { type: "sup" })
	| (TextRange & { type: "sub" })
	| (TextRange & { type: "code" })
	| (TextRange & { type: "strike" })
	/** The range is the ruby base; `text` is the annotation, which is not canonical text. */
	| (TextRange & { type: "ruby"; text: string })
	/** Horizontal-in-vertical (tate-chu-yoko). */
	| (TextRange & { type: "textCombine" })
	/** External: `href` is http(s) only. */
	| (TextRange & { type: "link"; href: string })
	| (TextRange & { type: "internalLink"; target: TextOffset })
	| (TextRange & { type: "footnoteRef"; id: string })
	| (TextRange & { type: "lang"; lang: string; dir?: TextDirection })
	/** Inline MathML; the range is its text alternative. */
	| (TextRange & { type: "math"; math: MathNode });

export type MarkType = Mark["type"];

/** A heading's text is ordinary canonical text; the heading exists only here, never as a `#` line. */
export interface Heading extends TextRange {
	level: 1 | 2 | 3 | 4 | 5 | 6;
}

export interface MarkupChapter {
	title: string;
	start: TextOffset;
	/** Depth in the source's table of contents; absent at the top. */
	level?: number;
}

/** An image placed before the text at `at` (the text length for a trailing image). */
export interface ImageAnchor {
	at: TextOffset;
	/** The image's key in the book's image store. */
	image: string;
	alt?: string;
}

/** Where a printed edition's page begins. */
export interface PageBreak {
	at: TextOffset;
	label: string;
}

export const MATH_TAGS = [
	"math",
	"mi",
	"mn",
	"mo",
	"ms",
	"mtext",
	"mspace",
	"mrow",
	"mfrac",
	"msqrt",
	"mroot",
	"mstyle",
	"merror",
	"mpadded",
	"mphantom",
	"mfenced",
	"menclose",
	"msub",
	"msup",
	"msubsup",
	"munder",
	"mover",
	"munderover",
	"mmultiscripts",
	"mprescripts",
	"none",
	"mtable",
	"mtr",
	"mtd",
	"mlabeledtr",
	"semantics",
	"annotation",
] as const;
export type MathTag = (typeof MATH_TAGS)[number];

export const MATH_ATTRIBUTES = [
	"accent",
	"accentunder",
	"close",
	"columnalign",
	"columnspan",
	"depth",
	"dir",
	"display",
	"displaystyle",
	"encoding",
	"fence",
	"form",
	"height",
	"largeop",
	"linethickness",
	"lspace",
	"mathvariant",
	"maxsize",
	"minsize",
	"movablelimits",
	"notation",
	"open",
	"rowalign",
	"rowspan",
	"rspace",
	"scriptlevel",
	"separator",
	"separators",
	"stretchy",
	"symmetric",
	"width",
] as const;
export type MathAttribute = (typeof MATH_ATTRIBUTES)[number];

/**
 * MathML as data rather than a markup string: only allowlisted tags and
 * attributes exist, so a renderer builds it with createElementNS and never
 * parses HTML from another account.
 */
export interface MathNode {
	tag: MathTag;
	attrs?: Partial<Record<MathAttribute, string>>;
	children?: (MathNode | string)[];
}

export interface BookMarkup {
	formatVersion: number;
	blocks: Block[];
	marks: Mark[];
	headings: Heading[];
	chapters: MarkupChapter[];
	imageAnchors: ImageAnchor[];
	pageBreaks: PageBreak[];
}
