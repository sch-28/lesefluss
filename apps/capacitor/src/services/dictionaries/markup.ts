/** The only elements a definition keeps; every attribute is dropped. */
export type EntryTag =
	| "b"
	| "i"
	| "u"
	| "em"
	| "strong"
	| "br"
	| "p"
	| "div"
	| "span"
	| "ul"
	| "ol"
	| "li"
	| "sup"
	| "sub";

export type EntryNode = string | { tag: EntryTag; children: EntryNode[] };

const ALLOWED = new Set<string>([
	"b",
	"i",
	"u",
	"em",
	"strong",
	"br",
	"p",
	"div",
	"span",
	"ul",
	"ol",
	"li",
	"sup",
	"sub",
]);

/** Block elements of HTML and XDXF kept as a plain block, so their line breaks survive. */
const AS_DIV = new Set([
	"blockquote",
	"h1",
	"h2",
	"h3",
	"h4",
	"h5",
	"h6",
	"dl",
	"dt",
	"dd",
	"table",
	"tr",
	"center",
	"section",
	"article",
	"pre",
	"def",
	"ar",
]);

/** Their text is code, a title or a control's, never part of the definition. */
const DROPPED = new Set([
	"script",
	"style",
	"template",
	"noscript",
	"iframe",
	"frame",
	"object",
	"embed",
	"svg",
	"math",
	"head",
	"title",
	"textarea",
	"select",
	"button",
	"img",
	"picture",
	"video",
	"audio",
	"canvas",
	"link",
	"meta",
	"base",
]);

const MAX_DEPTH = 32;
const MAX_ELEMENTS = 5_000;

export type SanitizedMarkup = { nodes: EntryNode[]; truncated: boolean };

/**
 * Rebuilds a definition's markup from an inert DOMParser document into plain
 * nodes of the allowlist. Nothing of the source reaches the page: unknown
 * elements are unwrapped to their text, so no link, image, style or script
 * survives, and the caller renders the nodes as React elements.
 * Text past `maxChars` is cut and `truncated` set.
 */
export function sanitizeMarkup(markup: string, maxChars: number): SanitizedMarkup {
	const doc = new DOMParser().parseFromString(markup, "text/html");
	let chars = 0;
	let elements = 0;
	let truncated = false;

	const walk = (node: Node, depth: number): EntryNode[] => {
		const out: EntryNode[] = [];
		for (const child of Array.from(node.childNodes)) {
			if (truncated) break;
			if (child.nodeType === Node.TEXT_NODE) {
				const text = child.textContent ?? "";
				const room = maxChars - chars;
				if (text.length > room) {
					out.push(text.slice(0, room));
					chars = maxChars;
					truncated = true;
					break;
				}
				chars += text.length;
				if (text) out.push(text);
				continue;
			}
			if (child.nodeType !== Node.ELEMENT_NODE) continue;
			const name = (child as Element).localName.toLowerCase();
			if (DROPPED.has(name)) continue;
			const children = walk(child, depth + 1);
			const tag = ALLOWED.has(name) ? name : AS_DIV.has(name) ? "div" : null;
			if (tag && depth < MAX_DEPTH && elements < MAX_ELEMENTS) {
				elements++;
				out.push({ tag: tag as EntryTag, children });
			} else {
				// No spread: an entry can unwrap to more children than a call takes arguments.
				for (const c of children) out.push(c);
			}
		}
		return out;
	};

	return { nodes: walk(doc.body, 0), truncated };
}
