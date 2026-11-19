export const ITALIC = 1;
export const BOLD = 2;
export const SMALL_CAPS = 4;
export const SUP = 8;
export const SUB = 16;
export const MONO = 32;
export const FLAG_NAMES = ["italic", "bold", "smallCaps", "sup", "sub", "mono"] as const;

export type StyleView = Pick<
	CSSStyleDeclaration,
	| "display"
	| "whiteSpace"
	| "fontStyle"
	| "fontWeight"
	| "fontVariantCaps"
	| "fontVariant"
	| "verticalAlign"
	| "fontFamily"
>;
export type StyleOf = (el: Element) => StyleView;

const MONO_FAMILY = /(^|[\s,"'])(monospace|courier|consolas|menlo|monaco)|mono\b/i;
const SKIP = new Set(["script", "style", "template", "head", "title"]);
const BLOCK_DISPLAY =
	/^(block|list-item|table|table-row|table-caption|flex|grid|flow-root|table-row-group|table-header-group|table-footer-group)(?![\w-])/;

/** The inherited part of the flags: everything but sup/sub, which vertical-align does not inherit. */
export function ownFlags(cs: StyleView): number {
	let f = 0;
	if (cs.fontStyle === "italic" || cs.fontStyle.startsWith("oblique")) f |= ITALIC;
	const weight = cs.fontWeight === "bold" ? 700 : Number.parseInt(cs.fontWeight, 10);
	if (weight >= 600) f |= BOLD;
	if (/small-caps|petite-caps/.test(`${cs.fontVariantCaps} ${cs.fontVariant}`)) f |= SMALL_CAPS;
	if (MONO_FAMILY.test(cs.fontFamily)) f |= MONO;
	return f;
}

function shiftFlags(cs: StyleView): number {
	if (cs.verticalAlign === "super") return SUP;
	if (cs.verticalAlign === "sub") return SUB;
	return 0;
}

/** `char`: the image sits before the block that starts there; the text length when it ends the body. */
export type ImageAnchor = { char: number; src: string; alt: string };

export type Canonical = {
	/** Blocks separated by "\n\n". No in-band markup: a literal "#" line in a code block stays text. */
	text: string;
	/** Heading blocks by the char their text starts at, ascending. */
	headings: { char: number; level: number }[];
	/** Style runs over `text`, half-open, never empty, adjacent runs differ. */
	runs: { start: number; end: number; flags: number }[];
	images: ImageAnchor[];
	/** Every non-whitespace character of the body's text nodes in document order, and its flags. */
	ref: { chars: string; flags: Uint8Array };
};

const isWs = (c: string) => /\s/.test(c);

/**
 * Walks a rendered body once and builds the canonical text with style runs
 * from computed styles (never from class names), plus the reference: every
 * non-whitespace character with its flags. No text node is skipped, hidden
 * ones included, so the canonical text drops nothing by construction.
 */
export function extractCanonical(body: Element, styleOf: StyleOf): Canonical {
	let text = "";
	const runs: Canonical["runs"] = [];
	const images: ImageAnchor[] = [];
	const refChars: string[] = [];
	const refFlags: number[] = [];
	let pending: 0 | 1 | 2 | 3 = 0;
	let unanchored: ImageAnchor[] = [];
	const headings: Canonical["headings"] = [];
	/** Set until the heading's first text, so an image or block child inside it comes first. */
	let headingLevel = 0;

	const separate = (level: 1 | 2 | 3) => {
		if (level > pending) pending = level;
	};
	const emit = (s: string, flags: number) => {
		if (!s) return;
		const before = text.length;
		if (text.length > 0 && pending > 0) {
			text += pending === 3 ? "\n\n" : pending === 2 ? "\n" : " ";
		}
		const spaceOnly = pending === 1;
		pending = 0;
		for (const image of unanchored) image.char = text.length;
		unanchored = [];
		const start = text.length;
		if (headingLevel) headings.push({ char: start, level: headingLevel });
		headingLevel = 0;
		text += s;
		const last = runs[runs.length - 1];
		if (flags === 0) return;
		const joins =
			last && last.flags === flags && (last.end === start || (spaceOnly && last.end === before));
		if (joins) last.end = text.length;
		else runs.push({ start, end: text.length, flags });
	};

	const visit = (node: Node, inherited: number, shift: number, pre: boolean) => {
		if (node.nodeType === 3) {
			const raw = node.nodeValue ?? "";
			const flags = inherited | shift;
			for (const ch of raw) {
				if (!isWs(ch)) {
					refChars.push(ch);
					refFlags.push(flags);
				}
			}
			if (pre) {
				const lines = raw.split("\n");
				lines.forEach((line, i) => {
					if (i > 0) separate(2);
					const trimmed = line.replace(/\s+$/, "");
					emit(trimmed, flags);
					if (trimmed.length < line.length && i === lines.length - 1) separate(1);
				});
				return;
			}
			const parts = raw.split(/\s+/);
			parts.forEach((part, i) => {
				if (i > 0) separate(1);
				emit(part, flags);
			});
			return;
		}
		if (node.nodeType !== 1) return;
		const el = node as Element;
		const tag = el.localName.toLowerCase();
		if (SKIP.has(tag)) return;
		if (tag === "img" || tag === "image") {
			const src =
				el.getAttribute("src") ?? el.getAttribute("href") ?? el.getAttribute("xlink:href") ?? "";
			const image = { char: -1, src, alt: el.getAttribute("alt") ?? "" };
			images.push(image);
			unanchored.push(image);
			separate(3);
			return;
		}
		if (tag === "br") {
			separate(2);
			return;
		}
		const cs = styleOf(el);
		const block = BLOCK_DISPLAY.test(cs.display);
		const heading = /^h[1-6]$/.test(tag) ? Number(tag[1]) : 0;
		const ws = cs.whiteSpace;
		const isPre = ws === "pre" || ws === "pre-wrap" || ws === "break-spaces";
		const cellLike = cs.display === "table-cell";
		if (block) separate(3);
		if (cellLike) separate(1);
		const flags = ownFlags(cs);
		const childShift = block ? 0 : shift | shiftFlags(cs);
		if (heading) headingLevel = heading;
		for (const child of Array.from(el.childNodes)) visit(child, flags, childShift, isPre);
		if (heading) headingLevel = 0;
		if (block) separate(3);
		if (cellLike) separate(1);
	};

	visit(body, ownFlags(styleOf(body)), 0, false);
	for (const image of unanchored) image.char = text.length;
	return {
		text,
		headings,
		runs,
		images,
		ref: { chars: refChars.join(""), flags: Uint8Array.from(refFlags) },
	};
}
