import {
	type Block,
	type BlockAlign,
	type Heading,
	isMarkupLinkHref,
	MARKUP_LANG_PATTERN,
	MARKUP_LIMITS,
	MATH_ATTRIBUTES,
	MATH_TAGS,
	MAX_MARKUP_DEPTH,
	type Mark,
	type MathNode,
	storableText,
	type TextDirection,
	textOffset,
	type WritingMode,
} from "@lesefluss/core";
import { DROPPED_LINK_ATTR } from "./sanitize";

/**
 * The style properties the converter reads, as `getComputedStyle` reports them.
 * Lengths are in px. A `StyleOf` may answer from a real layout engine
 * (computed) or from tags and declared CSS alone (declared).
 */
export interface StyleView {
	display: string;
	whiteSpace: string;
	fontStyle: string;
	fontWeight: string;
	fontVariantCaps: string;
	fontVariant: string;
	verticalAlign: string;
	fontFamily: string;
	textAlign: string;
	marginLeft: string;
	paddingLeft: string;
	textIndent: string;
	fontSize: string;
	direction: string;
	writingMode: string;
	textDecorationLine: string;
	textCombineUpright: string;
}

export type StyleOf = (el: Element) => StyleView;

/** A link to another place in the archive, resolved once every section is converted. */
export interface PendingInternalLink {
	start: number;
	end: number;
	path: string;
	fragment: string;
	/** A noteref's footnote id: a footnoteRef when the book has that footnote, else a plain internal link. */
	noteId?: string;
}

export interface SectionImage {
	at: number;
	src: string;
	alt: string;
}

/**
 * One section's canonical text and the markup over it. Offsets are UTF-16
 * units into `text`; the parser shifts them when it joins sections.
 */
export interface ConvertedSection {
	text: string;
	blocks: Block[];
	marks: Mark[];
	headings: Heading[];
	images: SectionImage[];
	pageBreaks: { at: number; label: string }[];
	internalLinks: PendingInternalLink[];
	/** Element id to the offset of the first text at or after it. */
	anchors: Map<string, number>;
	/** Elements the converter has no mapping for, by tag; their text is kept. */
	unknownElements: Map<string, number>;
	/** Links with an href that is neither http(s) nor inside the book, kept as plain text. */
	droppedLinks: number;
}

export interface ConvertOptions {
	/** Archive path of the section, the base for relative hrefs and the namespace of its footnote ids. */
	sectionPath: string;
	/** Called before each element's style is read; may throw to stop the convert, as a time limit does. */
	beforeElement?: () => void;
}

const ITALIC = 1;
const BOLD = 2;
const SMALL_CAPS = 4;
const SUP = 8;
const SUB = 16;
const MONO = 32;
const STRIKE = 64;
const COMBINE = 128;
const FLAG_MARKS: [number, Mark["type"]][] = [
	[ITALIC, "em"],
	[BOLD, "strong"],
	[SMALL_CAPS, "smallCaps"],
	[SUP, "sup"],
	[SUB, "sub"],
	[MONO, "code"],
	[STRIKE, "strike"],
	[COMBINE, "textCombine"],
];

const MONO_FAMILY = /(^|[\s,"'])(monospace|courier|consolas|menlo|monaco)|mono\b/i;
const SKIP = new Set(["script", "style", "template", "head", "title"]);
const BLOCK_DISPLAY =
	/^(block|list-item|table|table-row|table-cell|table-caption|flex|grid|flow-root|table-row-group|table-header-group|table-footer-group)(?![\w-])/;
const HTML_WS = /[ \t\n\r\f]+/;
const TRAILING_WS = /[ \t\r\f]+$/;
// NUL and unpaired surrogates cannot be stored (see the core codec), so they become U+FFFD.
/** Block frames below this depth are opened; deeper containers are hoisted. */
const MAX_BLOCK_DEPTH = MAX_MARKUP_DEPTH - 1;

const mathTags = new Set<string>(MATH_TAGS);
const mathAttributes = new Set<string>(MATH_ATTRIBUTES);

const KNOWN_INLINE = new Set([
	"a",
	"abbr",
	"acronym",
	"b",
	"bdi",
	"bdo",
	"big",
	"br",
	"cite",
	"code",
	"data",
	"del",
	"dfn",
	"em",
	"font",
	"i",
	"img",
	"image",
	"ins",
	"kbd",
	"label",
	"mark",
	"q",
	"rb",
	"rp",
	"rt",
	"rtc",
	"ruby",
	"s",
	"samp",
	"small",
	"span",
	"strike",
	"strong",
	"sub",
	"sup",
	"svg",
	"g",
	"text",
	"tspan",
	"time",
	"tt",
	"u",
	"var",
	"wbr",
	"hr",
	"col",
	"colgroup",
	"math",
]);
const CONTAINER_TAGS = new Set([
	"body",
	"div",
	"p",
	"center",
	"thead",
	"tbody",
	"tfoot",
	"legend",
	"blockquote",
	"ul",
	"ol",
	"li",
	"dl",
	"dt",
	"dd",
	"aside",
	"pre",
	"listing",
	"xmp",
	"table",
	"tr",
	"td",
	"th",
	"caption",
	"figcaption",
	"figure",
	"h1",
	"h2",
	"h3",
	"h4",
	"h5",
	"h6",
	"html",
]);
/** What the codec accepts as a generic block's tag. */
const GENERIC_TAG_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;
const GENERIC_TAGS = new Set([
	"section",
	"article",
	"header",
	"footer",
	"nav",
	"main",
	"address",
	"hgroup",
	"details",
	"summary",
	"fieldset",
	"form",
	"menu",
	"dialog",
	"search",
]);

type BlockKind = Block["kind"];
type Draft = Omit<Block, "start" | "end"> & { start?: number; end?: number };

interface Frame {
	draft: Draft;
	children: Block[];
	/** Separator a sibling block needs: 3 blank line, 2 newline, 1 space. */
	sep: 1 | 2 | 3;
	effective: Effective;
	verse: boolean;
	/** Empty children that sit at the next text, or at this block's end when no text follows inside it. */
	unplaced?: ((at: number) => void)[];
	/** Raw first-line indent in ems, for a line inside a verse group. */
	indentEm?: number;
}

interface Effective {
	lang?: string;
	dir?: TextDirection;
	writingMode?: WritingMode;
	align?: BlockAlign;
}

interface OpenSpan {
	start: number | null;
	close(end: number): void;
}

function types(el: Element): string[] {
	const raw =
		el.getAttribute("epub:type") ??
		el.getAttributeNS?.("http://www.idpf.org/2007/ops", "type") ??
		"";
	return raw.split(HTML_WS).filter(Boolean);
}

function roles(el: Element): string[] {
	return (el.getAttribute("role") ?? "").split(HTML_WS).filter(Boolean);
}

function classes(el: Element): string[] {
	return (el.getAttribute("class") ?? "").split(HTML_WS).filter(Boolean);
}

function px(value: string): number {
	const n = Number.parseFloat(value);
	return Number.isFinite(n) ? n : 0;
}

function collapse(s: string): string {
	return s.split(HTML_WS).filter(Boolean).join(" ");
}

function ownLang(el: Element): string | undefined {
	const lang =
		el.getAttribute("lang") ??
		el.getAttribute("xml:lang") ??
		el.getAttributeNS?.("http://www.w3.org/XML/1998/namespace", "lang");
	return lang && MARKUP_LANG_PATTERN.test(lang) ? lang : undefined;
}

function ownDir(el: Element): TextDirection | undefined {
	const dir = el.getAttribute("dir")?.toLowerCase();
	return dir === "rtl" || dir === "ltr" ? dir : undefined;
}

function alignOf(cs: StyleView, dir: TextDirection | undefined): BlockAlign | undefined {
	const a = cs.textAlign;
	if (a === "center" || a === "-webkit-center") return "center";
	if (a === "right" || a === "-webkit-right") return "right";
	if (a === "end") return dir === "rtl" ? undefined : "right";
	if (a === "start" && dir === "rtl") return "right";
	return undefined;
}

function writingModeOf(cs: StyleView): WritingMode | undefined {
	const w = cs.writingMode;
	if (w === "vertical-rl" || w === "tb-rl" || w === "tb") return "vertical-rl";
	if (w === "vertical-lr") return "vertical-lr";
	return undefined;
}

function ownFlags(cs: StyleView): number {
	let f = 0;
	if (cs.fontStyle === "italic" || cs.fontStyle.startsWith("oblique")) f |= ITALIC;
	const weight = cs.fontWeight === "bold" ? 700 : Number.parseInt(cs.fontWeight, 10);
	if (weight >= 600) f |= BOLD;
	if (/small-caps|petite-caps/.test(`${cs.fontVariantCaps} ${cs.fontVariant}`)) f |= SMALL_CAPS;
	if (MONO_FAMILY.test(cs.fontFamily)) f |= MONO;
	return f;
}

/** Decorations and vertical-align are not inherited in CSS but reach every inline descendant. */
function propagatedFlags(cs: StyleView): number {
	let f = 0;
	if (cs.verticalAlign === "super") f |= SUP;
	else if (cs.verticalAlign === "sub") f |= SUB;
	if (cs.textDecorationLine.includes("line-through")) f |= STRIKE;
	if (cs.textCombineUpright === "all" || cs.textCombineUpright.startsWith("digits")) f |= COMBINE;
	return f;
}

function isPreWhitespace(cs: StyleView): boolean {
	const ws = cs.whiteSpace;
	return ws === "pre" || ws === "pre-wrap" || ws === "break-spaces" || ws.startsWith("pre ");
}

const FOOTNOTE_TYPES = new Set(["footnote", "endnote", "rearnote", "note"]);
const FOOTNOTE_ROLES = new Set(["doc-footnote", "doc-endnote"]);
const VERSE_TYPES = new Set([
	"z3998:verse",
	"z3998:poem",
	"z3998:song",
	"z3998:hymn",
	"z3998:lyrics",
]);
const VERSE_CLASSES = /^(verse|poem|poetry|stanza|lyrics|song)$/i;

function isFootnote(el: Element): boolean {
	return (
		types(el).some((t) => FOOTNOTE_TYPES.has(t)) || roles(el).some((r) => FOOTNOTE_ROLES.has(r))
	);
}

function isVerse(el: Element): boolean {
	return (
		types(el).some((t) => VERSE_TYPES.has(t)) || classes(el).some((c) => VERSE_CLASSES.test(c))
	);
}

function isNoteRef(el: Element): boolean {
	return types(el).includes("noteref") || roles(el).includes("doc-noteref");
}

function isPageBreak(el: Element): boolean {
	return types(el).includes("pagebreak") || roles(el).includes("doc-pagebreak");
}

function headingLevel(el: Element, tag: string): Heading["level"] | 0 {
	if (/^h[1-6]$/.test(tag)) return Number(tag[1]) as Heading["level"];
	if (roles(el).includes("heading")) {
		const level = Number.parseInt(el.getAttribute("aria-level") ?? "2", 10);
		return (level >= 1 && level <= 6 ? level : 2) as Heading["level"];
	}
	return 0;
}

function boundedInt(raw: string | null, min: number, max: number): number | undefined {
	if (raw === null) return undefined;
	const n = Number.parseInt(raw, 10);
	return Number.isFinite(n) && n >= min && n <= max ? n : undefined;
}

type Href = { external: string } | { path: string; fragment: string } | null;

/** Resolve an href written in `sectionPath` against the archive. Never fetches. */
export function resolveHref(sectionPath: string, href: string): Href {
	const trimmed = href.trim();
	if (!trimmed) return null;
	if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
		return /^https?:/i.test(trimmed) ? { external: trimmed } : null;
	}
	try {
		const base = new URL(`http://archive.invalid/${sectionPath.replace(/^\/+/, "")}`);
		const url = new URL(trimmed, base);
		if (url.host !== "archive.invalid") return null;
		return {
			path: `/${decodeURIComponent(url.pathname.replace(/^\/+/, ""))}`,
			fragment: decodeURIComponent(url.hash.slice(1)),
		};
	} catch {
		return null;
	}
}

/** The id a footnote and the references to it share: unique across the book's sections. */
export function noteId(path: string, fragment: string): string | null {
	const id = `${path}#${fragment}`;
	return fragment && id.length <= MARKUP_LIMITS.idChars ? storableText(id) : null;
}

function toMathNode(el: Element, depth: number): MathNode {
	const tag = el.localName.toLowerCase();
	const node: MathNode = { tag: (mathTags.has(tag) ? tag : "mrow") as MathNode["tag"] };
	const attrs: Record<string, string> = {};
	for (const attr of Array.from(el.attributes)) {
		const name = attr.localName.toLowerCase();
		if (mathAttributes.has(name) && attr.value.length <= MARKUP_LIMITS.mathAttrChars) {
			attrs[name] = storableText(attr.value);
		}
	}
	if (Object.keys(attrs).length > 0) node.attrs = attrs as MathNode["attrs"];
	const children: (MathNode | string)[] = [];
	for (const child of Array.from(el.childNodes)) {
		if (child.nodeType === 3) {
			const text = storableText(collapse(child.nodeValue ?? "")).slice(
				0,
				MARKUP_LIMITS.mathTextChars,
			);
			if (text) children.push(text);
		} else if (child.nodeType === 1) {
			const childEl = child as Element;
			if (depth + 1 >= MAX_MARKUP_DEPTH) {
				const text = storableText(collapse(childEl.textContent ?? "")).slice(
					0,
					MARKUP_LIMITS.mathTextChars,
				);
				if (text) children.push(text);
			} else children.push(toMathNode(childEl, depth + 1));
		}
	}
	if (children.length > 0) node.children = children;
	return node;
}

/**
 * Walks a section body once and builds its canonical text with blocks and
 * marks over it. Inline styles come from `styleOf` (the CSS cascade, never
 * class names alone), so a class-only italic is an `em`. Every text node is
 * visited, hidden ones included, so no text is dropped; an element the walk
 * has no mapping for keeps its text and is counted in `unknownElements`.
 * Headings are recorded out of band and never written into the text.
 */
export function convertSection(
	body: Element,
	styleOfRaw: StyleOf,
	options: ConvertOptions,
): ConvertedSection {
	const styleCache = new Map<Element, StyleView>();
	const styleOf = (el: Element): StyleView => {
		let cs = styleCache.get(el);
		if (!cs) {
			options.beforeElement?.();
			cs = styleOfRaw(el);
			styleCache.set(el, cs);
		}
		return cs;
	};
	const { sectionPath } = options;

	let text = "";
	let pending: 0 | 1 | 2 | 3 = 0;
	const runs: { start: number; end: number; flags: number }[] = [];
	const marks: Mark[] = [];
	const headings: Heading[] = [];
	const images: SectionImage[] = [];
	const pageBreaks: ConvertedSection["pageBreaks"] = [];
	const internalLinks: PendingInternalLink[] = [];
	const anchors = new Map<string, number>();
	const unknownElements = new Map<string, number>();
	let droppedLinks = 0;
	/** Things that sit before the next text: images, page breaks, anchors. */
	let waiting: ((at: number) => void)[] = [];
	let unstarted: OpenSpan[] = [];

	const root: Frame = {
		draft: { kind: "generic" } as Draft,
		children: [],
		sep: 3,
		effective: {},
		verse: false,
	};
	const stack: Frame[] = [root];

	const separate = (level: 1 | 2 | 3) => {
		if (level > pending) pending = level;
	};

	const emit = (raw: string, flags: number) => {
		if (!raw) return;
		const s = storableText(raw);
		if (text.length > 0 && pending > 0) text += pending === 3 ? "\n\n" : pending === 2 ? "\n" : " ";
		pending = 0;
		const start = text.length;
		for (const place of waiting) place(start);
		waiting = [];
		for (const span of unstarted) span.start = start;
		unstarted = [];
		text += s;
		if (flags === 0) return;
		const last = runs[runs.length - 1];
		if (last && last.flags === flags && last.end === start) last.end = text.length;
		else runs.push({ start, end: text.length, flags });
	};

	const openSpan = (close: (start: number, end: number) => void): OpenSpan => {
		const span: OpenSpan = {
			start: null,
			close(end) {
				if (span.start !== null && end > span.start) close(span.start, end);
				else unstarted = unstarted.filter((s) => s !== span);
			},
		};
		unstarted.push(span);
		return span;
	};

	/** The book's own language is not repeated on every block, so the walk stops below the body. */
	const closestLang = (el: Element): string | undefined => {
		for (let at: Element | null = el; at && at !== body; at = at.parentElement) {
			const lang = ownLang(at);
			if (lang) return lang;
		}
		return undefined;
	};

	const effectiveFor = (el: Element, cs: StyleView): Effective => {
		const dir = cs.direction === "rtl" ? "rtl" : "ltr";
		return { lang: closestLang(el), dir, writingMode: writingModeOf(cs), align: alignOf(cs, dir) };
	};

	const openBlock = (draft: Draft, sep: 1 | 2 | 3, effective: Effective, verse: boolean): Frame => {
		const parent = stack[stack.length - 1];
		const d = draft as Draft & Effective;
		if (effective.lang && effective.lang !== parent.effective.lang) d.lang = effective.lang;
		if (effective.dir && effective.dir !== (parent.effective.dir ?? "ltr")) d.dir = effective.dir;
		if (effective.writingMode && effective.writingMode !== parent.effective.writingMode)
			d.writingMode = effective.writingMode;
		if (effective.align && effective.align !== parent.effective.align) d.align = effective.align;
		const frame: Frame = { draft, children: [], sep, effective, verse };
		separate(sep);
		const span = openSpan((start, end) => {
			frame.draft.start = start;
			frame.draft.end = end;
		});
		(frame as Frame & { span: OpenSpan }).span = span;
		stack.push(frame);
		return frame;
	};

	const closeBlock = (frame: Frame) => {
		stack.pop();
		(frame as Frame & { span: OpenSpan }).span.close(text.length);
		separate(frame.sep);
		const parent = stack[stack.length - 1];
		const block = frame.draft as Block;
		if (frame.children.length > 0) block.children = frame.children;
		if (frame.draft.start === undefined) {
			if (!KEEPS_EMPTY.has(block.kind)) {
				// An empty wrapper goes, but a scene break or blank cell inside it stays.
				parent.children.push(...frame.children);
				if (frame.unplaced) {
					parent.unplaced ??= [];
					parent.unplaced.push(...frame.unplaced);
				}
				return;
			}
			const place = (at: number) => placeEmpty(block, at);
			waiting.push(place);
			parent.unplaced ??= [];
			parent.unplaced.push(place);
		} else {
			for (const place of frame.unplaced ?? []) place(text.length);
			if (block.kind === "verseGroup") assignVerseIndents(frame);
		}
		parent.children.push(block);
	};

	const lineIndents = new WeakMap<Block, number>();
	const assignVerseIndents = (group: Frame) => {
		const lines = group.children.filter((b) => b.kind === "verseLine" && lineIndents.has(b));
		if (lines.length === 0) return;
		let min = Number.POSITIVE_INFINITY;
		for (const line of lines) min = Math.min(min, lineIndents.get(line) ?? 0);
		for (const line of lines) {
			const level = Math.min(3, Math.round((lineIndents.get(line) ?? 0) - min));
			if (level >= 1 && line.kind === "verseLine") line.indent = level as 1 | 2 | 3;
		}
	};

	const isBlockEl = (cs: StyleView, tag: string): boolean => {
		if (tag === "math") return false;
		if (cs.display === "none" || cs.display === "")
			return CONTAINER_TAGS.has(tag) || GENERIC_TAGS.has(tag);
		return BLOCK_DISPLAY.test(cs.display);
	};

	const hasBlockChild = (el: Element): boolean => {
		for (const child of Array.from(el.children)) {
			const tag = child.localName.toLowerCase();
			if (SKIP.has(tag)) continue;
			if (tag === "math") {
				if (child.getAttribute("display") === "block") return true;
				continue;
			}
			if (isBlockEl(styleOf(child), tag)) return true;
			if (hasBlockChild(child)) return true;
		}
		return false;
	};

	const countUnknown = (tag: string) => {
		if (KNOWN_INLINE.has(tag) || CONTAINER_TAGS.has(tag) || GENERIC_TAGS.has(tag)) return;
		unknownElements.set(tag, (unknownElements.get(tag) ?? 0) + 1);
	};

	const draftFor = (el: Element, tag: string, leaf: boolean, inVerse: boolean): Draft | null => {
		if (tag === "body" || tag === "html") return null;
		if (inVerse && tag !== "table" && tag !== "tr" && tag !== "td" && tag !== "th") {
			return { kind: leaf ? "verseLine" : "verseGroup" } as Draft;
		}
		if (isFootnote(el)) {
			const id = el.getAttribute("id");
			const nid = id ? noteId(sectionPath, id) : null;
			if (nid) return { kind: "footnote", id: nid } as Draft;
			return { kind: "aside" } as Draft;
		}
		if (isVerse(el)) return { kind: "verseGroup" } as Draft;
		if (types(el).includes("epigraph")) return { kind: "epigraph" } as Draft;
		switch (tag) {
			case "blockquote":
				return { kind: "quote" } as Draft;
			case "ul":
			case "ol": {
				const ordered = tag === "ol";
				const startNumber = ordered
					? boundedInt(
							el.getAttribute("start"),
							MARKUP_LIMITS.startNumberMin,
							MARKUP_LIMITS.startNumberMax,
						)
					: undefined;
				return {
					kind: "list",
					...(ordered && { ordered }),
					...(startNumber !== undefined && { startNumber }),
				} as Draft;
			}
			case "li":
				return { kind: "listItem" } as Draft;
			case "dl":
				return { kind: "definitionList" } as Draft;
			case "dt":
				return { kind: "definitionTerm" } as Draft;
			case "dd":
				return { kind: "definitionDetails" } as Draft;
			case "aside":
				return { kind: "aside" } as Draft;
			case "pre":
			case "listing":
			case "xmp":
				return { kind: "preformatted" } as Draft;
			case "table":
				return { kind: "table" } as Draft;
			case "tr":
				return { kind: "tableRow" } as Draft;
			case "td":
			case "th": {
				const colSpan = boundedInt(el.getAttribute("colspan"), 2, MARKUP_LIMITS.colSpan);
				const rowSpan = boundedInt(el.getAttribute("rowspan"), 2, MARKUP_LIMITS.rowSpan);
				return {
					kind: "tableCell",
					...(tag === "th" && { header: true }),
					...(colSpan !== undefined && { colSpan }),
					...(rowSpan !== undefined && { rowSpan }),
				} as Draft;
			}
			case "caption":
			case "figcaption":
				return { kind: "caption" } as Draft;
			case "figure":
				return { kind: "figure" } as Draft;
			case "thead":
			case "tbody":
			case "tfoot":
				return null;
		}
		if (GENERIC_TAGS.has(tag)) return { kind: "generic", tag } as Draft;
		if (!CONTAINER_TAGS.has(tag) && !KNOWN_INLINE.has(tag)) return unknownBlock(tag);
		return leaf ? ({ kind: "paragraph" } as Draft) : null;
	};

	const sepFor = (kind: BlockKind, parent: Frame): 1 | 2 | 3 => {
		if (kind === "tableCell") return 1;
		if (kind === "tableRow") return 2;
		if (kind === "verseLine" && parent.draft.kind === "verseGroup") return 2;
		return 3;
	};

	const visitRuby = (el: Element, flags: number, carry: number, suppress: number, pre: boolean) => {
		let base = openSpan(() => {});
		for (const child of Array.from(el.childNodes)) {
			const tag = child.nodeType === 1 ? (child as Element).localName.toLowerCase() : "";
			if (tag === "rp") continue;
			if (tag === "rt" || tag === "rtc") {
				const annotation = storableText(collapse(child.textContent ?? "")).slice(
					0,
					MARKUP_LIMITS.rubyChars,
				);
				const baseStart = base.start;
				const end = text.length;
				base.close(end);
				if (annotation && baseStart !== null && end > baseStart) {
					marks.push({
						type: "ruby",
						start: textOffset(baseStart),
						end: textOffset(end),
						text: annotation,
					});
				}
				base = openSpan(() => {});
				continue;
			}
			visit(child, flags, carry, suppress, pre);
		}
		base.close(text.length);
	};

	const visitMath = (el: Element) => {
		const alt = storableText(collapse(el.getAttribute("alttext") ?? el.textContent ?? ""));
		if (!alt) return;
		const math = toMathNode(el, 0);
		const display = el.getAttribute("display") === "block";
		if (display && stack.length < MAX_BLOCK_DEPTH) {
			const frame = openBlock(
				{ kind: "math", math } as Draft,
				3,
				stack[stack.length - 1].effective,
				false,
			);
			emit(alt, 0);
			closeBlock(frame);
			return;
		}
		const span = openSpan((start, end) => {
			marks.push({ type: "math", start: textOffset(start), end: textOffset(end), math });
		});
		emit(alt, 0);
		span.close(text.length);
	};

	const visitText = (raw: string, flags: number, pre: boolean) => {
		if (pre) {
			const lines = raw.split("\n");
			lines.forEach((line, i) => {
				if (i > 0) separate(2);
				const trimmed = line.replace(TRAILING_WS, "");
				emit(trimmed, flags);
				if (trimmed.length < line.length && i === lines.length - 1) separate(1);
			});
			return;
		}
		const parts = raw.split(HTML_WS);
		parts.forEach((part, i) => {
			if (i > 0) separate(1);
			emit(part, flags);
		});
	};

	const placeWaiting = (place: (at: number) => void) => {
		waiting.push(place);
	};

	/**
	 * `flags`: the inherited style of the parent element; `carry`: flags CSS does
	 * not inherit but that reach inline descendants; `suppress`: weight a heading
	 * or header cell already implies, which is not repeated as a mark.
	 */
	const visit = (node: Node, flags: number, carry: number, suppress: number, pre: boolean) => {
		if (node.nodeType === 3 || node.nodeType === 4) {
			visitText(node.nodeValue ?? "", (flags | carry) & ~suppress, pre);
			return;
		}
		if (node.nodeType !== 1) return;
		const el = node as Element;
		const tag = el.localName.toLowerCase();
		if (SKIP.has(tag)) return;
		countUnknown(tag);

		const id = el.getAttribute("id") ?? (tag === "a" ? el.getAttribute("name") : null);
		if (id && !anchors.has(id)) {
			anchors.set(id, -1);
			placeWaiting((at) => anchors.set(id, at));
		}

		if (tag === "img" || tag === "image") {
			const src =
				el.getAttribute("data-lf-src") ??
				el.getAttribute("src") ??
				el.getAttribute("href") ??
				el.getAttribute("xlink:href") ??
				"";
			const image: SectionImage = { at: -1, src, alt: el.getAttribute("alt") ?? "" };
			images.push(image);
			placeWaiting((at) => {
				image.at = at;
			});
			return;
		}
		if (tag === "br") {
			separate(2);
			return;
		}
		if (tag === "hr") {
			if (stack.length < MAX_BLOCK_DEPTH)
				closeBlock(
					openBlock({ kind: "sceneBreak" } as Draft, 3, stack[stack.length - 1].effective, false),
				);
			else separate(3);
			return;
		}
		if (tag === "math") {
			visitMath(el);
			return;
		}

		const cs = styleOf(el);
		if (isPageBreak(el)) {
			const label = storableText(
				collapse(el.getAttribute("title") ?? el.getAttribute("aria-label") ?? el.textContent ?? ""),
			).slice(0, MARKUP_LIMITS.pageLabelChars);
			const entry = { at: -1, label };
			pageBreaks.push(entry);
			placeWaiting((at) => {
				entry.at = at;
			});
		}

		const parent = stack[stack.length - 1];
		const block = el !== body && isBlockEl(cs, tag);
		const level = headingLevel(el, tag);
		let frame: Frame | null = null;
		if (block) {
			const leaf = !hasBlockChild(el);
			const draft = stack.length < MAX_BLOCK_DEPTH ? draftFor(el, tag, leaf, parent.verse) : null;
			const effective = effectiveFor(el, cs);
			if (draft) {
				const verse = draft.kind === "verseGroup";
				frame = openBlock(draft, sepFor(draft.kind, parent), effective, verse);
				if (draft.kind === "verseLine") {
					const em = px(cs.fontSize) || 16;
					frame.indentEm = (px(cs.marginLeft) + px(cs.paddingLeft) + px(cs.textIndent)) / em;
				}
			} else {
				separate(3);
			}
		}

		let headingSpan: OpenSpan | null = null;
		if (level) {
			headingSpan = openSpan((start, end) => {
				headings.push({ start: textOffset(start), end: textOffset(end), level });
			});
		}

		const childSuppress = level || tag === "th" ? suppress | (ownFlags(cs) & BOLD) : suppress;
		const childFlags = ownFlags(cs);
		const childCarry = (block ? 0 : carry) | propagatedFlags(cs);
		const childPre = block ? isPreWhitespace(cs) : pre || isPreWhitespace(cs);

		const inlineSpans: OpenSpan[] = [];
		if (!block) {
			const lang = ownLang(el);
			if (lang && lang !== parent.effective.lang) {
				const dir = ownDir(el);
				inlineSpans.push(
					openSpan((start, end) => {
						marks.push({
							type: "lang",
							start: textOffset(start),
							end: textOffset(end),
							lang,
							...(dir && { dir }),
						});
					}),
				);
			}
		}
		if (tag === "a") {
			const href = el.getAttribute("href") ?? el.getAttribute("xlink:href");
			const resolved = href ? resolveHref(sectionPath, href) : null;
			const isDropped =
				el.hasAttribute(DROPPED_LINK_ATTR) ||
				(href?.trim() &&
					(!resolved || ("external" in resolved && !isMarkupLinkHref(resolved.external))));
			if (isDropped) droppedLinks++;
			if (resolved && "external" in resolved) {
				if (isMarkupLinkHref(resolved.external)) {
					const target = resolved.external;
					inlineSpans.push(
						openSpan((start, end) => {
							marks.push({
								type: "link",
								start: textOffset(start),
								end: textOffset(end),
								href: target,
							});
						}),
					);
				}
			} else if (resolved) {
				const nid = isNoteRef(el) ? noteId(resolved.path, resolved.fragment) : null;
				inlineSpans.push(
					openSpan((start, end) => {
						internalLinks.push({
							start,
							end,
							path: resolved.path,
							fragment: resolved.fragment,
							...(nid && { noteId: nid }),
						});
					}),
				);
			}
		}

		if (tag === "ruby") visitRuby(el, childFlags, childCarry, childSuppress, childPre);
		else
			for (const child of Array.from(el.childNodes))
				visit(child, childFlags, childCarry, childSuppress, childPre);

		for (const span of inlineSpans) span.close(text.length);
		headingSpan?.close(text.length);
		if (frame) {
			const indentEm = frame.indentEm;
			closeBlock(frame);
			const siblings = stack[stack.length - 1].children;
			const placed = siblings[siblings.length - 1];
			if (indentEm !== undefined && placed === frame.draft)
				lineIndents.set(placed as Block, indentEm);
		} else if (block) separate(3);
	};

	visit(body, ownFlags(styleOf(body)), 0, 0, false);
	for (const place of waiting) place(text.length);

	return {
		text,
		blocks: root.children,
		marks: [...marks, ...flagMarks(text, runs)].sort((a, b) => a.start - b.start || b.end - a.end),
		headings: headings.sort((a, b) => a.start - b.start),
		images,
		pageBreaks,
		internalLinks,
		anchors,
		unknownElements,
		droppedLinks,
	};
}

/**
 * Blocks kept with no text, as a zero-length range: a blank table cell or row
 * holds its column, a scene break is the break itself.
 */
const KEEPS_EMPTY = new Set<BlockKind>(["tableCell", "tableRow", "sceneBreak"]);

function placeEmpty(block: Block, at: number): void {
	if (block.start !== undefined) return;
	block.start = textOffset(at);
	block.end = textOffset(at);
	for (const child of block.children ?? []) placeEmpty(child, at);
}

/** A block the converter has no mapping for keeps its tag, so a newer reader can still style it. */
function unknownBlock(tag: string): Draft {
	return (GENERIC_TAG_NAME.test(tag) ? { kind: "generic", tag } : { kind: "generic" }) as Draft;
}

/** One mark per style flag, joined across the single spaces between words. */
function flagMarks(text: string, runs: { start: number; end: number; flags: number }[]): Mark[] {
	const out: Mark[] = [];
	for (const [flag, type] of FLAG_MARKS) {
		let open: { start: number; end: number } | null = null;
		for (const run of runs) {
			if (!(run.flags & flag)) continue;
			if (open && /^ *$/.test(text.slice(open.end, run.start))) {
				open.end = run.end;
				continue;
			}
			if (open)
				out.push({ type, start: textOffset(open.start), end: textOffset(open.end) } as Mark);
			open = { start: run.start, end: run.end };
		}
		if (open) out.push({ type, start: textOffset(open.start), end: textOffset(open.end) } as Mark);
	}
	return out;
}

/** Shift every offset of a converted section by `by` units, for joining sections. */
export function shiftBlocks(blocks: Block[], by: number): Block[] {
	return blocks.map((b) => ({
		...b,
		start: textOffset(b.start + by),
		end: textOffset(b.end + by),
		...(b.children && { children: shiftBlocks(b.children, by) }),
	}));
}

export function shiftMark(mark: Mark, by: number): Mark {
	const shifted = { ...mark, start: textOffset(mark.start + by), end: textOffset(mark.end + by) };
	return shifted as Mark;
}
