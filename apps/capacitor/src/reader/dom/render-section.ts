import {
	BLOCK_ALIGNS,
	type Block,
	type Heading,
	type ImageAnchor,
	MAX_MARKUP_DEPTH,
	type Mark,
	type MathNode,
	TEXT_DIRECTIONS,
	type TextRange,
	WRITING_MODES,
} from "@lesefluss/core";
import { type BookModel, type Section, wordAtOrAfterChar } from "../model/book-model";
import { buildMath } from "./build-math";
import { isLayoutTable } from "./layout-table";
import { Sweep } from "./mark-sweep";
import { assertRenderInvariant } from "./render-invariant";
import { cssString, isOwnImageUrl, pixelSize, safeHref, spanCount } from "./safe-values";

/**
 * Marks an element whose text is not canonical text (ruby annotations,
 * footnote labels, MathML). Everything else in a rendered section is the
 * section's canonical slice, character for character.
 */
export const NON_CANONICAL_ATTR = "data-nc";

const aligns = new Set<string>(BLOCK_ALIGNS);
const directions = new Set<string>(TEXT_DIRECTIONS);
const writingModes = new Set<string>(WRITING_MODES);
const LANG_PATTERN = /^[A-Za-z0-9-]{1,35}$/;
/** Bounds how deep a leaf's marks nest in the DOM. */
const MAX_SPAN_DEPTH = 16;

/** Resolves an image key to a URL from the app's own stores; anything else is dropped. */
export type ImageLoader = (key: string) => Promise<string | null>;

/** The size an image was stored with, for a figure whose markup has none. */
export type ImageSize = (
	key: string,
) => { width: unknown; height: unknown; isLineArt?: unknown } | undefined;

export interface RenderOptions {
	loadImage?: ImageLoader;
	imageSize?: ImageSize;
}

interface Ctx {
	doc: Document;
	text: string;
	wordChars: Int32Array;
	marks: Sweep<Mark>;
	headings: Sweep<Heading>;
	anchors: ImageAnchor[];
	loadImage?: ImageLoader;
	imageSize?: ImageSize;
	images: Map<string, Promise<string | null>>;
	/** Math marks whose MathML is in the DOM; only their alt text may be hidden. */
	shownMath: Set<InlineSpan>;
	hidden: readonly TextRange[];
	titles: ReadonlyMap<number, string> | undefined;
}

interface Figure {
	width?: number;
	height?: number;
}

/**
 * Renders one section as plain DOM, outside React. Book text only ever enters
 * as text nodes and book values only through validated attributes, so no
 * markup can inject elements, handlers or URLs.
 */
export function renderSection(
	model: BookModel,
	section: Section,
	options: RenderOptions = {},
	doc: Document = document,
): HTMLElement {
	const { start, end } = section;
	const ctx: Ctx = {
		doc,
		text: model.text,
		wordChars: model.wordChars,
		marks: new Sweep(
			model.markup.marks
				.filter((m) => m.start < end && m.end > start && m.end > m.start && isKnownMark(m))
				.sort((a, b) => a.start - b.start || b.end - a.end),
		),
		headings: new Sweep(
			model.markup.headings
				.filter((h) => h.start < end && h.end > start && h.end > h.start && isHeadingLevel(h.level))
				.sort((a, b) => a.start - b.start),
		),
		anchors: model.markup.imageAnchors
			.filter((a) => a.at >= start && (a.at < end || (a.at === end && end === model.text.length)))
			.sort((a, b) => a.at - b.at)
			.filter((a, i, sorted) => !isRepeat(a, sorted[i - 1])),
		loadImage: options.loadImage,
		imageSize: options.imageSize,
		images: new Map(),
		shownMath: new Set(),
		hidden: model.hidden ?? [],
		titles: model.titles,
	};

	const root = doc.createElement("section");
	root.className = "lf-section";
	root.dataset.section = String(section.index);
	stampPosition(ctx, root, start);
	renderBlocks(
		ctx,
		root,
		section.blocks,
		start,
		end,
		end === model.text.length,
		true,
		undefined,
		0,
	);
	if (end === model.text.length) {
		for (const anchor of ctx.anchors) if (anchor.at === end) root.append(imageFor(ctx, anchor));
	}
	if (import.meta.env.DEV) assertRenderInvariant(root, model.text, section);
	return root;
}

function renderBlocks(
	ctx: Ctx,
	parent: Element,
	blocks: readonly Block[],
	start: number,
	end: number,
	endsHere: boolean,
	topLevel: boolean,
	figure: Figure | undefined,
	depth: number,
): void {
	let cursor = start;
	for (const block of [...blocks].sort((a, b) => a.start - b.start)) {
		const from = Math.max(block.start, cursor);
		const to = Math.min(block.end, end);
		if (to <= from && !isPointIn(block, cursor, end, endsHere)) continue;
		renderGap(ctx, parent, cursor, from, topLevel);
		const title = topLevel ? ctx.titles?.get(from) : undefined;
		if (title !== undefined) parent.append(chapterTitle(ctx, title));
		parent.append(renderBlock(ctx, block, from, to, parent, figure, depth));
		cursor = to;
	}
	renderGap(ctx, parent, cursor, end, topLevel);
}

/**
 * A zero-length block (a blank table cell, a scene break) renders once: at an
 * `end` that is a section cut it belongs to the next section.
 */
function isPointIn(block: Block, from: number, to: number, endsHere: boolean): boolean {
	return (
		block.start === block.end &&
		block.start >= from &&
		(block.start < to || (endsHere && block.start === to))
	);
}

function chapterTitle(ctx: Ctx, title: string): HTMLElement {
	const el = ctx.doc.createElement("h2");
	el.className = "lf-chapter-title";
	el.setAttribute(NON_CANONICAL_ATTR, "");
	el.textContent = title;
	return el;
}

/** Text between blocks. Whitespace stays a bare text node so it collapses away. */
function renderGap(ctx: Ctx, parent: Element, from: number, to: number, topLevel: boolean): void {
	if (to <= from) return;
	const slice = ctx.text.slice(from, to);
	const hasImage = hasAnchorIn(ctx, from, to);
	if (!hasImage && slice.trim() === "") {
		parent.append(ctx.doc.createTextNode(slice));
		return;
	}
	const lead = slice.length - slice.trimStart().length;
	const trail = slice.length - slice.trimEnd().length;
	const coreFrom = hasAnchorIn(ctx, from, from + lead) ? from : from + lead;
	const coreTo = hasAnchorIn(ctx, to - trail, to) ? to : Math.max(coreFrom, to - trail);
	if (coreFrom > from) parent.append(ctx.doc.createTextNode(ctx.text.slice(from, coreFrom)));
	renderGapCore(ctx, parent, coreFrom, coreTo, topLevel);
	if (to > coreTo) parent.append(ctx.doc.createTextNode(ctx.text.slice(coreTo, to)));
}

function renderGapCore(ctx: Ctx, parent: Element, from: number, to: number, top: boolean): void {
	const hidden = ctx.hidden.find((h) => h.start <= from && from < h.end);
	if (hidden) {
		const markerEnd = Math.min(hidden.end, to);
		const marker = ctx.doc.createElement("span");
		marker.className = "lf-alt-hidden";
		marker.setAttribute("aria-hidden", "true");
		marker.append(ctx.doc.createTextNode(ctx.text.slice(from, markerEnd)));
		parent.append(marker);
		if (markerEnd < to) renderGapCore(ctx, parent, markerEnd, to, top);
		return;
	}
	const later = ctx.hidden.find((h) => h.start > from && h.start < to);
	if (later) {
		renderGap(ctx, parent, from, later.start, top);
		renderGapCore(ctx, parent, later.start, to, top);
		return;
	}
	const heading = top ? headingCovering(ctx, from, to) : undefined;
	const el = heading
		? ctx.doc.createElement(`h${heading.level}`)
		: ctx.doc.createElement(top ? "p" : "span");
	el.classList.add("lf-gap");
	stampPosition(ctx, el, from);
	renderInline(ctx, el, from, to, undefined, heading);
	parent.append(el);
}

function renderBlock(
	ctx: Ctx,
	block: Block,
	from: number,
	to: number,
	parent: Element,
	figure: Figure | undefined,
	depth: number,
): Element {
	const el = elementFor(ctx, block, from, to, parent);
	stampPosition(ctx, el, from);
	applyBlockBase(el, block);
	// A block cut by a section boundary renders its pieces seamless.
	if (from > block.start) el.setAttribute("data-cont", "");
	if (to < block.end) el.setAttribute("data-cut", "");

	if (block.kind === "math") {
		renderMathBlock(ctx, el, block.math, from, to);
		return el;
	}
	if (
		block.kind === "footnote" &&
		from === block.start &&
		typeof block.label === "string" &&
		block.label
	) {
		const label = ctx.doc.createElement("span");
		label.className = "lf-footnote-label";
		label.setAttribute(NON_CANONICAL_ATTR, "");
		label.textContent = block.label;
		el.append(label);
	}
	const innerFigure =
		block.kind === "figure" ? { width: block.width, height: block.height } : figure;
	if (block.children?.length && depth < MAX_MARKUP_DEPTH) {
		renderBlocks(
			ctx,
			el,
			block.children,
			from,
			to,
			to === block.end,
			false,
			innerFigure,
			depth + 1,
		);
	} else {
		const ownHeading = /^h[1-6]$/.test(el.localName) ? headingCovering(ctx, from, to) : undefined;
		renderInline(ctx, el, from, to, innerFigure, ownHeading);
	}
	if (block.kind === "table" && isLayoutTable(el)) el.classList.add("lf-layout-table");
	return el;
}

function elementFor(ctx: Ctx, block: Block, from: number, to: number, parent: Element): Element {
	const { doc } = ctx;
	switch (block.kind) {
		case "quote":
			return doc.createElement("blockquote");
		case "list": {
			const list = doc.createElement(block.ordered ? "ol" : "ul");
			if (!block.ordered) return list;
			const first = Number.isInteger(block.startNumber) ? (block.startNumber as number) : 1;
			const before = block.children?.filter((item) => item.end <= from).length ?? 0;
			if (first !== 1 || before > 0) list.setAttribute("start", String(first + before));
			return list;
		}
		case "listItem": {
			const item = doc.createElement("li");
			if (typeof block.marker === "string" && block.marker)
				item.style.listStyleType = cssString(block.marker.slice(0, 8));
			return item;
		}
		case "definitionList":
			return doc.createElement("dl");
		case "definitionTerm":
			return doc.createElement("dt");
		case "definitionDetails":
			return doc.createElement("dd");
		case "verseGroup":
			return withClass(doc.createElement("div"), "lf-verse");
		case "verseLine": {
			const line = withClass(doc.createElement("div"), "lf-line");
			if (block.indent === 1 || block.indent === 2 || block.indent === 3)
				line.dataset.indent = String(block.indent);
			return line;
		}
		case "drama": {
			const part = ["speaker", "speech", "direction"].includes(block.part) ? block.part : "speech";
			return withClass(doc.createElement("div"), `lf-drama-${part}`);
		}
		case "epigraph":
			return withClass(doc.createElement("div"), "lf-epigraph");
		case "aside":
			return doc.createElement("aside");
		case "preformatted":
			return doc.createElement("pre");
		case "table":
			return doc.createElement("table");
		case "tableRow":
			return doc.createElement("tr");
		case "tableCell": {
			const cell = doc.createElement(block.header ? "th" : "td");
			const colSpan = spanCount(block.colSpan);
			const rowSpan = spanCount(block.rowSpan);
			if (colSpan) cell.colSpan = colSpan;
			if (rowSpan) cell.rowSpan = rowSpan;
			return cell;
		}
		case "caption": {
			const tag = parent.localName;
			return doc.createElement(tag === "table" ? "caption" : tag === "figure" ? "figcaption" : "p");
		}
		case "math":
			return withClass(doc.createElement("div"), "lf-math");
		case "figure":
			return doc.createElement("figure");
		case "sceneBreak":
			return withClass(doc.createElement("div"), "lf-scene-break");
		case "footnote": {
			const note = withClass(doc.createElement("div"), "lf-footnote");
			if (typeof block.id === "string") note.dataset.footnoteId = block.id;
			return note;
		}
		case "generic":
			return headingTag(ctx, from, to, block) ?? doc.createElement("div");
		default:
			return headingTag(ctx, from, to, block) ?? doc.createElement("p");
	}
}

function headingTag(ctx: Ctx, from: number, to: number, block: Block): Element | undefined {
	if (block.children?.length) return undefined;
	const heading = headingCovering(ctx, from, to);
	return heading ? ctx.doc.createElement(`h${heading.level}`) : undefined;
}

function headingCovering(ctx: Ctx, from: number, to: number): Heading | undefined {
	return ctx.headings.overlapping(from, to).find((h) => h.start <= from && h.end >= to);
}

function isHeadingLevel(level: unknown): boolean {
	return Number.isInteger(level) && (level as number) >= 1 && (level as number) <= 6;
}

/** Kindle EPUBs carry every image twice, one per render target; the classic import drops the repeat too. */
const isRepeat = (anchor: ImageAnchor, previous: ImageAnchor | undefined): boolean =>
	previous !== undefined && previous.at === anchor.at && previous.image === anchor.image;

function anchorsIn(ctx: Ctx, from: number, to: number): ImageAnchor[] {
	const { anchors } = ctx;
	let lo = 0;
	let hi = anchors.length;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		if (anchors[mid].at < from) lo = mid + 1;
		else hi = mid;
	}
	let end = lo;
	while (end < anchors.length && anchors[end].at < to) end++;
	return anchors.slice(lo, end);
}

function hasAnchorIn(ctx: Ctx, from: number, to: number): boolean {
	return to > from && anchorsIn(ctx, from, to).length > 0;
}

/**
 * Leaf text with its inline marks. The range is cut at every mark and image
 * boundary; each piece opens the marks covering it, outermost first, and
 * keeps the elements it shares with the piece before. Marks past the
 * overlap and depth caps are dropped; their text still renders.
 */
function renderInline(
	ctx: Ctx,
	parent: Element,
	from: number,
	to: number,
	figure: Figure | undefined,
	ownHeading: Heading | undefined,
): void {
	const spans: InlineSpan[] = [...ctx.marks.overlapping(from, to)];
	for (const h of ctx.headings.overlapping(from, to))
		if (h !== ownHeading)
			spans.push({ type: "heading", start: h.start, end: h.end, level: h.level });
	const marks = spans.sort((a, b) => a.start - b.start || b.end - a.end);
	const anchors = anchorsIn(ctx, from, to);

	const cuts = new Set<number>([from, to]);
	for (const m of marks) {
		if (m.start > from && m.start < to) cuts.add(m.start);
		if (m.end > from && m.end < to) cuts.add(m.end);
	}
	for (const a of anchors) cuts.add(a.at);
	const points = [...cuts].sort((a, b) => a - b);

	const stack: { span: InlineSpan; el: Element; inner: Element }[] = [];
	let anchorIndex = 0;
	let nextMark = 0;
	let open: InlineSpan[] = [];
	for (let i = 0; i < points.length - 1; i++) {
		const a = points[i];
		const b = points[i + 1];
		while (nextMark < marks.length && marks[nextMark].start <= a) open.push(marks[nextMark++]);
		open = open.filter((m) => m.end > a);
		const active = open.slice(0, MAX_SPAN_DEPTH);
		let keep = 0;
		while (keep < stack.length && keep < active.length && stack[keep].span === active[keep]) keep++;
		stack.length = keep;
		for (let k = keep; k < active.length; k++) {
			const into = stack.length ? stack[stack.length - 1].inner : parent;
			const opened = openSpan(ctx, active[k], a);
			into.append(opened.el);
			stack.push({ span: active[k], ...opened });
		}
		const target = stack.length ? stack[stack.length - 1].inner : parent;
		while (anchorIndex < anchors.length && anchors[anchorIndex].at === a) {
			target.append(imageFor(ctx, anchors[anchorIndex], figure));
			anchorIndex++;
		}
		target.append(ctx.doc.createTextNode(ctx.text.slice(a, b)));
		for (const entry of stack) {
			if (entry.span.type === "ruby" && entry.span.end === b) appendRubyText(ctx, entry);
		}
	}
}

type InlineSpan = Mark | { type: "heading"; start: number; end: number; level: number };

const KNOWN_MARKS = new Set<string>([
	"em",
	"strong",
	"smallCaps",
	"sup",
	"sub",
	"code",
	"strike",
	"ruby",
	"textCombine",
	"link",
	"internalLink",
	"footnoteRef",
	"lang",
	"math",
]);

function isKnownMark(mark: Mark): boolean {
	return KNOWN_MARKS.has(mark.type);
}

/** `inner` is where the span's text goes; it differs from `el` only for math. */
function openSpan(ctx: Ctx, span: InlineSpan, pieceStart: number): { el: Element; inner: Element } {
	const { doc } = ctx;
	const simple = (tag: string, cls?: string) => {
		const el = doc.createElement(tag);
		if (cls) el.className = cls;
		return { el, inner: el };
	};
	switch (span.type) {
		case "em":
			return simple("em");
		case "strong":
			return simple("strong");
		case "sup":
			return simple("sup");
		case "sub":
			return simple("sub");
		case "code":
			return simple("code");
		case "strike":
			return simple("s");
		case "smallCaps":
			return simple("span", "lf-small-caps");
		case "textCombine":
			return simple("span", "lf-tcy");
		case "ruby":
			return simple("ruby");
		case "heading": {
			const out = simple("span", `lf-heading lf-h${span.level}`);
			out.el.setAttribute("role", "heading");
			out.el.setAttribute("aria-level", String(span.level));
			return out;
		}
		case "lang": {
			const out = simple("span");
			if (typeof span.lang === "string" && LANG_PATTERN.test(span.lang))
				out.el.setAttribute("lang", span.lang);
			if (typeof span.dir === "string" && directions.has(span.dir))
				out.el.setAttribute("dir", span.dir);
			return out;
		}
		case "link": {
			const out = simple("a", "lf-link");
			const href = safeHref(span.href);
			if (href) {
				out.el.setAttribute("href", href);
				out.el.setAttribute("rel", "noopener noreferrer");
				out.el.setAttribute("target", "_blank");
			}
			return out;
		}
		case "internalLink":
		case "footnoteRef": {
			const isNote = span.type === "footnoteRef";
			const out = simple("a", isNote ? "lf-footnote-ref" : "lf-link");
			if (isNote && typeof span.id === "string") out.el.setAttribute("data-footnote-ref", span.id);
			if (!isNote && Number.isInteger(span.target))
				out.el.setAttribute("data-target", String(span.target));
			// Without an href an anchor is out of the tab order, and Enter on it clicks nothing (book-taps does).
			out.el.setAttribute("role", "link");
			out.el.setAttribute("tabindex", "0");
			return out;
		}
		case "math": {
			const el = doc.createElement("span");
			el.className = "lf-math-inline";
			const alt = doc.createElement("span");
			alt.className = "lf-math-alt";
			const math = pieceStart === span.start ? buildMath(doc, span.math, 0) : null;
			if (math) {
				math.setAttribute(NON_CANONICAL_ATTR, "");
				el.append(math);
				ctx.shownMath.add(span);
			}
			if (ctx.shownMath.has(span)) {
				alt.classList.add("lf-alt-hidden");
				alt.setAttribute("aria-hidden", "true");
			}
			el.append(alt);
			return { el, inner: alt };
		}
		default:
			return simple("span");
	}
}

function appendRubyText(ctx: Ctx, entry: { span: InlineSpan; el: Element }): void {
	if (entry.span.type !== "ruby" || typeof entry.span.text !== "string") return;
	const rt = ctx.doc.createElement("rt");
	rt.setAttribute(NON_CANONICAL_ATTR, "");
	rt.textContent = entry.span.text;
	entry.el.append(rt);
}

/** The formula renders from MathML; its canonical alt text stays in the DOM, visually hidden. */
function renderMathBlock(ctx: Ctx, el: Element, node: MathNode, from: number, to: number): void {
	const math = buildMath(ctx.doc, node, 0);
	const alt = ctx.doc.createElement("span");
	alt.className = "lf-math-alt";
	alt.append(ctx.doc.createTextNode(ctx.text.slice(from, to)));
	if (math) {
		math.setAttribute(NON_CANONICAL_ATTR, "");
		math.setAttribute("display", "block");
		alt.classList.add("lf-alt-hidden");
		alt.setAttribute("aria-hidden", "true");
		el.append(math);
	}
	el.append(alt);
}

function imageFor(ctx: Ctx, anchor: ImageAnchor, figure?: Figure): HTMLImageElement {
	const img = ctx.doc.createElement("img");
	img.className = "lf-image";
	img.setAttribute(NON_CANONICAL_ATTR, "");
	img.draggable = false;
	img.alt = typeof anchor.alt === "string" ? anchor.alt : "";
	const stored = typeof anchor.image === "string" ? ctx.imageSize?.(anchor.image) : undefined;
	if (stored?.isLineArt === true) img.classList.add("lf-image--line-art");
	let width = pixelSize(figure?.width);
	let height = pixelSize(figure?.height);
	if (!(width && height) && stored) {
		width = pixelSize(stored?.width);
		height = pixelSize(stored?.height);
	}
	if (width && height) {
		img.width = width;
		img.height = height;
	} else {
		// Unsized, it holds a full-width 3:2 box; once decoded it takes its own size, so a small
		// drop cap is never blown up past it (LESE-359).
		img.addEventListener(
			"load",
			() => {
				if (img.hasAttribute("height") || !img.naturalWidth || !img.naturalHeight) return;
				img.width = img.naturalWidth;
				img.height = img.naturalHeight;
			},
			{ once: true },
		);
	}
	const { loadImage } = ctx;
	if (loadImage && typeof anchor.image === "string") {
		img.dataset.image = anchor.image;
		let pending = ctx.images.get(anchor.image);
		if (!pending) {
			pending = loadImage(anchor.image).catch(() => null);
			ctx.images.set(anchor.image, pending);
		}
		void pending.then((url) => {
			if (url && isOwnImageUrl(url)) img.src = url;
		});
	}
	return img;
}

function applyBlockBase(el: Element, block: Block): void {
	const style = (el as HTMLElement).style;
	if (typeof block.align === "string" && aligns.has(block.align)) style.textAlign = block.align;
	if (typeof block.dir === "string" && directions.has(block.dir)) el.setAttribute("dir", block.dir);
	if (typeof block.writingMode === "string" && writingModes.has(block.writingMode))
		style.writingMode = block.writingMode;
	if (typeof block.lang === "string" && LANG_PATTERN.test(block.lang))
		el.setAttribute("lang", block.lang);
}

function stampPosition(ctx: Ctx, el: Element, from: number): void {
	el.setAttribute("data-c", String(from));
	el.setAttribute("data-w", String(wordAtOrAfterChar(ctx.wordChars, from)));
}

function withClass<T extends Element>(el: T, cls: string): T {
	el.className = cls;
	return el;
}
