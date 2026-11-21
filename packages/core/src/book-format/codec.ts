import { z } from "zod";
import { isTextOffsetBoundary } from "./offsets";
import {
	BLOCK_ALIGNS,
	type Block,
	type BookMarkup,
	DRAMA_PARTS,
	FIGURE_ROLES,
	type Heading,
	type ImageAnchor,
	MATH_ATTRIBUTES,
	MATH_TAGS,
	type Mark,
	type MarkupChapter,
	type MathNode,
	type PageBreak,
	TEXT_DIRECTIONS,
	VERSE_INDENTS,
	WRITING_MODES,
} from "./types";

/** Longest serialized markup a book may sync. The server's push schema rejects anything longer. */
export const MAX_SYNCED_MARKUP_CHARS = 20_000_000;
/** Deepest block nesting, and deepest MathML tree. */
export const MAX_MARKUP_DEPTH = 32;
/** Blocks, marks, out-of-band entries and MathML nodes together. */
export const MAX_MARKUP_ITEMS = 2_000_000;
export const MAX_MARKUP_HREF_CHARS = 2000;

const HREF_PATTERN = /^https?:\/\/[^\s]+$/i;
// Invisible, zero-width and bidi characters, and userinfo, can make a shown link read as another host.
const SPOOFING_CHARS = /[\u0080-\u009f\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2069]/;
// format_version is a Postgres integer column generated from the markup.
const MAX_FORMAT_VERSION = 2_147_483_647;
export const MARKUP_LANG_PATTERN = /^[A-Za-z0-9-]{1,35}$/;
const NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;
/** What the codec accepts in each bounded field; a producer clamps to these so its markup passes. */
export const MARKUP_LIMITS = {
	idChars: 200,
	rubyChars: 500,
	pageLabelChars: 50,
	listMarkerChars: 40,
	mathTextChars: 1000,
	mathAttrChars: 200,
	chapterTitleChars: 500,
	chapterLevel: 16,
	imageKeyChars: 1000,
	imageAltChars: 2000,
	colSpan: 1000,
	rowSpan: 65_534,
	startNumberMin: -1_000_000,
	startNumberMax: 1_000_000_000,
} as const;

const offset = z.number().int().nonnegative();
// Postgres jsonb refuses NUL and unpaired surrogates, which would fail the whole push.
const UNSTORABLE = /\0|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
const storable = (s: string) => !UNSTORABLE.test(s);

/** `s` with every NUL and lone surrogate, which the codec refuses, replaced by U+FFFD. */
export function storableText(s: string): string {
	return s.replace(new RegExp(UNSTORABLE.source, "g"), "\ufffd");
}
const shortText = (max: number) => z.string().max(max).refine(storable);

function isPlainWebUrl(href: string): boolean {
	for (let i = 0; i < href.length; i++) {
		const code = href.charCodeAt(i);
		if (code < 0x20 || code === 0x7f) return false;
	}
	if (SPOOFING_CHARS.test(href)) return false;
	try {
		const url = new URL(href);
		return (
			(url.protocol === "http:" || url.protocol === "https:") &&
			url.hostname !== "" &&
			url.username === "" &&
			url.password === ""
		);
	} catch {
		return false;
	}
}

/** Whether `href` passes the `link` mark check, so a producer can leave out a link the server would refuse. */
export function isMarkupLinkHref(href: string): boolean {
	return (
		href.length <= MAX_MARKUP_HREF_CHARS &&
		storable(href) &&
		HREF_PATTERN.test(href) &&
		isPlainWebUrl(href)
	);
}

const baseBlockFields = {
	start: offset,
	end: offset,
	align: z.enum(BLOCK_ALIGNS).optional(),
	dir: z.enum(TEXT_DIRECTIONS).optional(),
	writingMode: z.enum(WRITING_MODES).optional(),
	lang: z.string().regex(MARKUP_LANG_PATTERN).optional(),
};
const baseMarkFields = { start: offset, end: offset };

// `math` is checked by hand: a recursive zod schema has no depth or size bound.
const mathField = { math: z.unknown() };

const BLOCK_FIELDS: Record<Block["kind"], z.ZodRawShape> = {
	paragraph: {},
	quote: {},
	list: {
		ordered: z.boolean().optional(),
		startNumber: z
			.number()
			.int()
			.min(MARKUP_LIMITS.startNumberMin)
			.max(MARKUP_LIMITS.startNumberMax)
			.optional(),
	},
	listItem: { marker: shortText(MARKUP_LIMITS.listMarkerChars).optional() },
	definitionList: {},
	definitionTerm: {},
	definitionDetails: {},
	verseGroup: {},
	verseLine: { indent: z.union(VERSE_INDENTS.map((i) => z.literal(i))).optional() },
	drama: { part: z.enum(DRAMA_PARTS) },
	epigraph: {},
	aside: {},
	preformatted: {},
	table: {},
	tableRow: {},
	tableCell: {
		header: z.boolean().optional(),
		colSpan: z.number().int().min(1).max(MARKUP_LIMITS.colSpan).optional(),
		rowSpan: z.number().int().min(1).max(MARKUP_LIMITS.rowSpan).optional(),
	},
	caption: {},
	math: mathField,
	figure: {
		role: z.enum(FIGURE_ROLES).optional(),
		width: z.number().int().min(0).max(100_000).optional(),
		height: z.number().int().min(0).max(100_000).optional(),
	},
	sceneBreak: {},
	footnote: {
		id: shortText(MARKUP_LIMITS.idChars),
		label: shortText(MARKUP_LIMITS.pageLabelChars).optional(),
	},
	generic: { tag: z.string().regex(NAME_PATTERN).optional() },
};

const MARK_FIELDS: Record<Mark["type"], z.ZodRawShape> = {
	em: {},
	strong: {},
	smallCaps: {},
	sup: {},
	sub: {},
	code: {},
	strike: {},
	ruby: { text: shortText(MARKUP_LIMITS.rubyChars) },
	textCombine: {},
	link: { href: shortText(MAX_MARKUP_HREF_CHARS).regex(HREF_PATTERN).refine(isPlainWebUrl) },
	internalLink: { target: offset },
	footnoteRef: { id: shortText(MARKUP_LIMITS.idChars) },
	lang: { lang: z.string().regex(MARKUP_LANG_PATTERN), dir: z.enum(TEXT_DIRECTIONS).optional() },
	math: mathField,
};

const blockSchemas = new Map<string, z.ZodType>(
	Object.entries(BLOCK_FIELDS).map(([kind, fields]) => [
		kind,
		z.object({ kind: z.literal(kind), ...baseBlockFields, ...fields }),
	]),
);
const markSchemas = new Map<string, z.ZodType>(
	Object.entries(MARK_FIELDS).map(([type, fields]) => [
		type,
		z.object({ type: z.literal(type), ...baseMarkFields, ...fields }),
	]),
);
const unknownBlockSchema = z.object({ kind: z.string().regex(NAME_PATTERN), ...baseBlockFields });
const rangeSchema = z.object(baseMarkFields);
const unknownMarkSchema = z.object({ type: z.string().regex(NAME_PATTERN), ...baseMarkFields });

const headingSchema = z.object({ ...baseMarkFields, level: z.number().int().min(1).max(6) });
const chapterSchema = z.object({
	title: shortText(MARKUP_LIMITS.chapterTitleChars),
	start: offset,
	level: z.number().int().min(0).max(MARKUP_LIMITS.chapterLevel).optional(),
});
const imageAnchorSchema = z.object({
	at: offset,
	image: shortText(MARKUP_LIMITS.imageKeyChars).min(1),
	alt: shortText(MARKUP_LIMITS.imageAltChars).optional(),
});
const pageBreakSchema = z.object({ at: offset, label: shortText(MARKUP_LIMITS.pageLabelChars) });

const mathTags = new Set<string>(MATH_TAGS);
const mathAttributes = new Set<string>(MATH_ATTRIBUTES);

/**
 * Strict: anything off makes the whole markup invalid (server intake).
 * Lenient: a reader keeps what it can place (forward compatibility).
 */
type Policy = "strict" | "lenient";

class InvalidMarkup extends Error {}

interface Context {
	policy: Policy;
	text: string | null;
	/** Upper bound for every offset; Infinity when the text is not at hand. */
	textLength: number;
	items: number;
}

function reject(ctx: Context, reason: string): null {
	if (ctx.policy === "strict") throw new InvalidMarkup(reason);
	return null;
}

function count(ctx: Context): void {
	if (++ctx.items > MAX_MARKUP_ITEMS) throw new InvalidMarkup("too many markup items");
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function placeable(ctx: Context, ...offsets: number[]): boolean {
	const { text } = ctx;
	return offsets.every(
		(o) => o <= ctx.textLength && (text === null || isTextOffsetBoundary(text, o)),
	);
}

function inRange(
	ctx: Context,
	start: number,
	end: number,
	outer: { start: number; end: number },
): boolean {
	return start <= end && start >= outer.start && end <= outer.end && placeable(ctx, start, end);
}

function decodeMath(raw: unknown, ctx: Context, depth: number): MathNode | null {
	if (depth > MAX_MARKUP_DEPTH) return reject(ctx, "math nested too deep");
	if (!isRecord(raw) || typeof raw.tag !== "string" || !mathTags.has(raw.tag))
		return reject(ctx, "math tag not allowed");
	count(ctx);
	const node: MathNode = { tag: raw.tag as MathNode["tag"] };
	if (raw.attrs !== undefined) {
		if (!isRecord(raw.attrs)) return reject(ctx, "math attrs");
		const attrs: Record<string, string> = {};
		for (const [name, value] of Object.entries(raw.attrs)) {
			if (
				!mathAttributes.has(name) ||
				typeof value !== "string" ||
				value.length > MARKUP_LIMITS.mathAttrChars ||
				!storable(value)
			) {
				reject(ctx, `math attribute ${name}`);
				continue;
			}
			attrs[name] = value;
		}
		node.attrs = attrs;
	}
	if (raw.children !== undefined) {
		if (!Array.isArray(raw.children)) return reject(ctx, "math children");
		const children: (MathNode | string)[] = [];
		for (const child of raw.children) {
			if (typeof child === "string") {
				if (child.length > MARKUP_LIMITS.mathTextChars || !storable(child))
					return reject(ctx, "math text");
				count(ctx);
				children.push(child);
				continue;
			}
			const decoded = decodeMath(child, ctx, depth + 1);
			if (decoded === null) return null;
			children.push(decoded);
		}
		node.children = children;
	}
	return node;
}

function decodeBlocks(
	raw: unknown,
	ctx: Context,
	depth: number,
	outer: { start: number; end: number },
): Block[] {
	if (!Array.isArray(raw)) {
		reject(ctx, "blocks is not a list");
		return [];
	}
	if (depth > MAX_MARKUP_DEPTH) {
		reject(ctx, "blocks nested too deep");
		return [];
	}
	const blocks: Block[] = [];
	for (const item of raw) {
		const block = decodeBlock(item, ctx, depth, outer);
		if (block) blocks.push(block);
	}
	return blocks;
}

function decodeBlock(
	raw: unknown,
	ctx: Context,
	depth: number,
	outer: { start: number; end: number },
): Block | null {
	count(ctx);
	if (!isRecord(raw)) return reject(ctx, "block is not an object");
	const known = typeof raw.kind === "string" ? blockSchemas.get(raw.kind) : undefined;
	let parsed = (known ?? unknownBlockSchema).safeParse(raw);
	let demoted = known === undefined;
	if (!parsed.success) {
		if (ctx.policy === "strict") return reject(ctx, `block ${String(raw.kind)}`);
		parsed = rangeSchema.safeParse(raw);
		demoted = true;
		if (!parsed.success) return null;
	}
	const fields = parsed.data as Record<string, unknown> & { start: number; end: number };
	if (!inRange(ctx, fields.start, fields.end, outer))
		return reject(ctx, "block outside its parent");
	// Unknown kinds keep only the base fields: on the server so nothing it cannot
	// check is stored, in a reader because an unknown block reads as a paragraph.
	let block: Record<string, unknown> =
		ctx.policy === "lenient" && demoted ? { ...fields, kind: "paragraph" } : fields;
	if (block.kind === "math" && !demoted) {
		const math = decodeMath(raw.math, ctx, 0);
		if (math === null) {
			const { math: _unreadable, ...rest } = block;
			block = { ...rest, kind: "paragraph" };
		} else block.math = math;
	}
	if (raw.children !== undefined) {
		const children = decodeBlocks(raw.children, ctx, depth + 1, fields);
		if (children.length > 0) block.children = children;
	}
	return block as unknown as Block;
}

function decodeMark(raw: unknown, ctx: Context): Mark | null {
	count(ctx);
	if (!isRecord(raw)) return reject(ctx, "mark is not an object");
	const known = typeof raw.type === "string" ? markSchemas.get(raw.type) : undefined;
	if (!known) {
		// A reader ignores a mark it does not know; the server keeps its range only.
		if (ctx.policy === "lenient") return null;
		const parsed = unknownMarkSchema.safeParse(raw);
		if (!parsed.success) return reject(ctx, "unknown mark");
		if (!inRange(ctx, parsed.data.start, parsed.data.end, { start: 0, end: ctx.textLength }))
			return reject(ctx, "mark outside the text");
		return parsed.data as unknown as Mark;
	}
	const parsed = known.safeParse(raw);
	if (!parsed.success) return reject(ctx, `mark ${raw.type}`);
	const mark = parsed.data as Mark & { math?: unknown; target?: number };
	if (!inRange(ctx, mark.start, mark.end, { start: 0, end: ctx.textLength }))
		return reject(ctx, "mark outside the text");
	if (mark.type === "internalLink" && !placeable(ctx, mark.target))
		return reject(ctx, "link target outside the text");
	if (mark.type === "math") {
		const math = decodeMath(raw.math, ctx, 0);
		if (math === null) return null;
		mark.math = math;
	}
	return mark as Mark;
}

function decodeList<T>(
	raw: unknown,
	ctx: Context,
	schema: z.ZodType,
	positions: (item: T) => number[],
): T[] {
	if (raw === undefined) return [];
	if (!Array.isArray(raw)) {
		reject(ctx, "not a list");
		return [];
	}
	const out: T[] = [];
	for (const item of raw) {
		count(ctx);
		const parsed = schema.safeParse(item);
		if (!parsed.success) {
			reject(ctx, "out-of-band entry");
			continue;
		}
		const value = parsed.data as T;
		const at = positions(value);
		if (!placeable(ctx, ...at) || (at.length === 2 && at[0] > at[1])) {
			reject(ctx, "entry outside the text");
			continue;
		}
		out.push(value);
	}
	return out;
}

function decode(raw: unknown, ctx: Context): BookMarkup | null {
	if (!isRecord(raw)) return reject(ctx, "markup is not an object");
	const version = raw.formatVersion;
	if (
		typeof version !== "number" ||
		!Number.isInteger(version) ||
		version < 1 ||
		version > MAX_FORMAT_VERSION
	)
		return reject(ctx, "formatVersion");
	const whole = { start: 0, end: ctx.textLength };
	const marks: Mark[] = [];
	if (raw.marks !== undefined) {
		if (!Array.isArray(raw.marks)) return reject(ctx, "marks is not a list");
		for (const item of raw.marks) {
			const mark = decodeMark(item, ctx);
			if (mark) marks.push(mark);
		}
	}
	return {
		formatVersion: version,
		blocks: raw.blocks === undefined ? [] : decodeBlocks(raw.blocks, ctx, 0, whole),
		marks,
		headings: decodeList<Heading>(raw.headings, ctx, headingSchema, (h) => [h.start, h.end]),
		chapters: decodeList<MarkupChapter>(raw.chapters, ctx, chapterSchema, (c) => [c.start]),
		imageAnchors: decodeList<ImageAnchor>(raw.imageAnchors, ctx, imageAnchorSchema, (a) => [a.at]),
		pageBreaks: decodeList<PageBreak>(raw.pageBreaks, ctx, pageBreakSchema, (p) => [p.at]),
	};
}

export function serializeBookMarkup(markup: BookMarkup): string {
	return JSON.stringify(markup);
}

/**
 * Reads markup of any format version. Forward compatible: a block of an
 * unknown kind (or a known kind this build cannot read) becomes a paragraph
 * over the same range, and an unknown mark is ignored. With `text`, anything
 * pointing past its end is left out. Null when the markup is unreadable.
 */
export function parseBookMarkup(json: string, text?: string): BookMarkup | null {
	let raw: unknown;
	try {
		raw = JSON.parse(json);
	} catch {
		return null;
	}
	try {
		return decode(raw, {
			policy: "lenient",
			text: text ?? null,
			textLength: text === undefined ? Number.POSITIVE_INFINITY : text.length,
			items: 0,
		});
	} catch (err) {
		if (err instanceof InvalidMarkup) return null;
		throw err;
	}
}

export type MarkupCheck = { ok: true; markup: BookMarkup } | { ok: false; reason: string };

/**
 * Checks markup a client sent before it is stored and served to other
 * accounts: shape, sizes, nesting, offsets within `text` and never inside a
 * surrogate pair, links http(s) or internal only, MathML allowlisted. Every
 * known field is checked, and unknown fields are dropped. An unknown block or
 * mark (a newer format version) keeps only its kind and range.
 */
export function checkBookMarkup(raw: unknown, text: string): MarkupCheck {
	try {
		const markup = decode(raw, { policy: "strict", text, textLength: text.length, items: 0 });
		return markup ? { ok: true, markup } : { ok: false, reason: "invalid" };
	} catch (err) {
		if (err instanceof InvalidMarkup) return { ok: false, reason: err.message };
		throw err;
	}
}
