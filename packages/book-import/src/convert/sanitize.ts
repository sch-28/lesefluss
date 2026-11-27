import type { DomParserLike } from "../types";

export const SECTION_CSP =
	"default-src 'none'; style-src 'unsafe-inline' blob: data:; img-src blob: data:; font-src blob: data:";

const XHTML_NS = "http://www.w3.org/1999/xhtml";
const REMOVE = new Set([
	"script",
	"base",
	"meta",
	"link",
	"frameset",
	"source",
	"track",
	"param",
	// SMIL can set an href after load, which would fetch what the scrub removed.
	"animate",
	"set",
	"animatemotion",
	"animatetransform",
	"discard",
	// Its content is not in `children`, yet a declarative shadow root renders it in the frame.
	"template",
]);
const UNWRAP = new Set([
	"iframe",
	"frame",
	"object",
	"embed",
	"applet",
	"audio",
	"video",
	"portal",
	"form",
	"noscript",
]);
const URL_ATTRIBUTES = new Set([
	"src",
	"srcset",
	"background",
	"poster",
	"lowsrc",
	"dynsrc",
	"formaction",
	"action",
	"ping",
	"data",
	"codebase",
	"manifest",
	"longdesc",
	"cite",
	"usemap",
	"archive",
	"classid",
	"profile",
	"srcdoc",
	"itemtype",
]);
const MAX_IMPORT_DEPTH = 3;
const MAX_SECTION_CSS_CHARS = 4_000_000;
/** Marks a link whose unsafe href the scrub removed, so the converter still counts it. */
export const DROPPED_LINK_ATTR = "data-lf-link-dropped";
const UNSAFE_LINK_SCHEME = /^(javascript|vbscript|data|file|blob):/i;
/** A URL parser drops these inside a scheme, so `java&#9;script:` is `javascript:`. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: the control characters are the point
const URL_IGNORED_CHARS = /[\u0000-\u0020]/g;

export type SectionMime = "application/xhtml+xml" | "text/html";

export interface ParsedSection {
	doc: Document;
	mime: SectionMime;
}

function hasParseError(doc: Document): boolean {
	return doc.getElementsByTagName("parsererror").length > 0 || !doc.documentElement;
}

/**
 * Parses a section as XHTML whatever its extension says: an EPUB chapter is
 * XHTML, and HTML5 parsing reshuffles a stray self-closed `<a id="p1"/>` and
 * loses paragraphs (an `.htm` chapter in Chromium). A section that is not
 * well-formed XML falls back to HTML.
 */
export function parseSection(source: string, parser: DomParserLike): ParsedSection {
	const xml = parser.parseFromString(source, "application/xhtml+xml");
	if (!hasParseError(xml)) return { doc: xml, mime: "application/xhtml+xml" };
	return { doc: parser.parseFromString(source, "text/html"), mime: "text/html" };
}

/** Reads an archive file as text; null when it is missing. Never reaches the network. */
export type ReadArchiveText = (path: string) => Promise<string | null>;

/** Archive path of `href` written in the file at `basePath`; null for anything remote. */
export function archivePath(basePath: string, href: string): string | null {
	const clean = href.trim().split(/[#?]/)[0];
	if (!clean || /^[a-z][a-z0-9+.-]*:/i.test(clean) || clean.startsWith("//")) return null;
	const joined = clean.startsWith("/") ? clean : `${basePath.replace(/[^/]*$/, "")}${clean}`;
	const stack: string[] = [];
	for (const part of joined.split("/")) {
		if (part === "" || part === ".") continue;
		if (part === "..") stack.pop();
		else stack.push(part);
	}
	return `/${stack.join("/")}`;
}

// No two quantifiers here can match the same characters: hostile CSS must not backtrack.
const URL_TOKEN = String.raw`url\(\s*(?:"([^"\n\r\f]*)"|'([^'\n\r\f]*)'|([^'"()\s]+))\s*\)`;
const IMPORT_RULE = new RegExp(
	String.raw`@import\s*(?:${URL_TOKEN}|"([^"\n\r\f]*)"|'([^'\n\r\f]*)')[^;]*;?`,
	"gi",
);
/**
 * A browser honours `@namespace` only before every other rule, so only the
 * sheet's leading rules are read; anything later is sanitized like the rest.
 */
const LEADING_RULE = new RegExp(
	String.raw`\s*(?:@charset\s*"[^"\n\r\f]*"\s*;|@namespace\s+(?:([\w-]+)\s+)?(?:${URL_TOKEN}|"([^"\n\r\f]*)"|'([^'\n\r\f]*)')\s*;)`,
	"iy",
);
const NAMESPACE_URI = /^[\w:/.#%~+=&?@!$,;-]*$/;

/**
 * An escape that spells a CSS delimiter stays escaped: decoded, `"\A"` or `\7D`
 * would end a string or a block and take the rules after it along.
 */
const KEEP_ESCAPED = /["'(){};:<>/*@\s]/;

/**
 * Decoded, so an escaped `u\72l(` is caught as `url(`. A backslash it decodes
 * to would start a new escape in the output, and a code point that cannot be
 * stored is not one either: both become U+FFFD.
 */
function decodeEscape(match: string, hex: string | undefined, char: string | undefined): string {
	if (hex === undefined) {
		if (char === "\n") return "";
		if (char === "\\") return "\ufffd";
		return char !== undefined && KEEP_ESCAPED.test(char) ? match : (char ?? "");
	}
	const code = Number.parseInt(hex, 16);
	if (code === 0 || code === 0x5c || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff))
		return "\ufffd";
	const decoded = String.fromCodePoint(code);
	return KEEP_ESCAPED.test(decoded) ? match : decoded;
}

/**
 * CSS with nothing that can fetch: every `url()` and `image-set()` becomes
 * `none`, after escapes are decoded. Leading `@namespace` rules are rebuilt
 * from their prefix and URI, with the URI as a string, which is never fetched.
 */
export function sanitizeCss(css: string): string {
	const decoded = decodeCssEscapes(stripComments(css));
	const namespaces: string[] = [];
	LEADING_RULE.lastIndex = 0;
	let rest = 0;
	for (let m = LEADING_RULE.exec(decoded); m; m = LEADING_RULE.exec(decoded)) {
		rest = LEADING_RULE.lastIndex;
		const [, prefix, dq, sq, bare, dqs, sqs] = m;
		const uri = dq ?? sq ?? bare ?? dqs ?? sqs;
		if (uri !== undefined && NAMESPACE_URI.test(uri))
			namespaces.push(`@namespace ${prefix ? `${prefix} ` : ""}"${uri}";`);
	}
	const cleaned = decoded
		.slice(rest)
		// A space, so the text around a removed rule never joins into a token.
		.replace(/@import[^;]*;?/gi, " ")
		.replace(/(-webkit-)?image-set\((?:[^()]|\([^()]*\))*\)/gi, "none")
		.replace(/(-webkit-)?image-set\(/gi, "none(")
		.replace(/url\((?:[^()]|\([^()]*\))*\)/gi, "none")
		.replace(/(url|src|expression)\(/gi, "none(")
		.replace(/-moz-binding/gi, "-x-binding")
		.replace(/behavior\s*:/gi, "x-behavior:");
	// Any consumer that re-parses a section as HTML would end the style element at `</style`.
	return `${namespaces.join("")}${cleaned}`.replace(/<\/(style)/gi, "<\\/$1");
}

export function decodeCssEscapes(css: string): string {
	// As CSS preprocesses input, so the one whitespace an escape eats is a whole CRLF.
	return css
		.replace(/\r\n?|\f/g, "\n")
		.replace(/\\([0-9a-fA-F]{1,6})\s?|\\([\s\S])/g, decodeEscape);
}

async function inlineImports(
	css: string,
	cssPath: string,
	read: ReadArchiveText,
	depth: number,
	seen: Set<string>,
	budget: { left: number },
): Promise<string> {
	const imports: { rule: string; path: string | null }[] = [];
	for (const m of stripComments(css).matchAll(IMPORT_RULE)) {
		const href = m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? "";
		imports.push({ rule: m[0], path: archivePath(cssPath, href) });
	}
	let out = css;
	for (const { rule, path } of imports) {
		let replacement = "";
		if (path && depth < MAX_IMPORT_DEPTH && !seen.has(path) && budget.left > 0) {
			seen.add(path);
			const text = await read(path);
			if (text !== null) {
				budget.left -= text.length;
				replacement = await inlineImports(text, path, read, depth + 1, seen, budget);
			}
		}
		out = out.replace(rule, () => replacement);
	}
	return out;
}

/** An unclosed comment runs to the end, as in CSS; matching it so also keeps this linear. */
export function stripComments(css: string): string {
	return css.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, "");
}

/** Every element in document order. linkedom's `getElementsByTagName("*")` returns none, so this walks. */
export function elementsOf(doc: Document): Element[] {
	const out: Element[] = [];
	const walk = (el: Element) => {
		out.push(el);
		for (const child of Array.from(el.children)) walk(child);
	};
	if (doc.documentElement) walk(doc.documentElement);
	return out;
}

function nameOf(el: Element): string {
	return el.localName.toLowerCase();
}

function unwrap(el: Element): void {
	const parent = el.parentNode;
	if (!parent) return;
	while (el.firstChild) parent.insertBefore(el.firstChild, el);
	parent.removeChild(el);
}

function createElement(doc: Document, mime: SectionMime, name: string): Element {
	return mime === "application/xhtml+xml"
		? doc.createElementNS(XHTML_NS, name)
		: doc.createElement(name);
}

function scrubAttributes(el: Element): void {
	const tag = nameOf(el);
	el.removeAttribute(DROPPED_LINK_ATTR);
	for (const attr of Array.from(el.attributes)) {
		const name = attr.name.toLowerCase();
		const local = attr.localName.toLowerCase();
		if (local.startsWith("on")) {
			el.removeAttributeNode(attr);
			continue;
		}
		if (name === "style") {
			el.setAttribute("style", sanitizeCss(attr.value));
			continue;
		}
		if (local === "href") {
			if (tag === "img" || tag === "image") {
				if (!el.hasAttribute("data-lf-src")) el.setAttribute("data-lf-src", attr.value);
				el.removeAttributeNode(attr);
				continue;
			}
			const keep =
				(tag === "a" && !UNSAFE_LINK_SCHEME.test(attr.value.replace(URL_IGNORED_CHARS, ""))) ||
				(tag === "use" && attr.value.trim().startsWith("#"));
			if (!keep) {
				if (tag === "a") el.setAttribute(DROPPED_LINK_ATTR, "");
				el.removeAttributeNode(attr);
			}
			continue;
		}
		if (URL_ATTRIBUTES.has(local)) {
			if (local === "src" && tag === "img" && !el.hasAttribute("data-lf-src")) {
				el.setAttribute("data-lf-src", attr.value);
			}
			el.removeAttributeNode(attr);
			continue;
		}
		// SVG presentation attributes (`fill`, `filter`, `mask`) take `url()` references too.
		if (/url\s*\(|image-set|src\s*\(/i.test(decodeCssEscapes(stripComments(attr.value))))
			attr.value = sanitizeCss(attr.value);
	}
}

/**
 * Sanitizes a parsed section in place: no script, no handler, no URL that
 * could leave the device. Images keep their archive path in `data-lf-src` and
 * lose `src`; the importer reads their bytes from the archive. Stylesheets are
 * inlined from the archive. The CSP meta it adds is a second line of defense. `sectionPath` is the section's archive
 * path; `read` reads the stylesheets it links, which are inlined.
 */
export async function sanitizeSection(
	section: ParsedSection,
	sectionPath: string,
	read: ReadArchiveText,
): Promise<void> {
	const { doc, mime } = section;
	for (const node of Array.from(doc.childNodes)) {
		// `<?xml-stylesheet?>` makes a browser fetch; a doctype can name an external DTD.
		// linkedom lists its doctype without parenting it, and fetches nothing.
		if ((node.nodeType === 7 || node.nodeType === 10) && node.parentNode === doc)
			doc.removeChild(node);
	}

	const stylesheets: { el: Element; path: string }[] = [];
	const linked = new Set<string>();
	for (const el of elementsOf(doc)) {
		if (nameOf(el) !== "link") continue;
		const rel = (el.getAttribute("rel") ?? "").toLowerCase().split(/\s+/);
		const href = el.getAttribute("href");
		const path = href ? archivePath(sectionPath, href) : null;
		if (rel.includes("stylesheet") && !rel.includes("alternate") && path && !linked.has(path)) {
			linked.add(path);
			stylesheets.push({ el, path });
		}
	}
	const budget = { left: MAX_SECTION_CSS_CHARS };
	const inlined = async (css: string, path: string, seen: Set<string>) => {
		if (css.length > budget.left) return "";
		budget.left -= css.length;
		return sanitizeCss(await inlineImports(css, path, read, 1, seen, budget));
	};
	for (const { el, path } of stylesheets) {
		const css = await read(path);
		if (css === null || !el.parentNode) continue;
		const style = createElement(doc, mime, "style");
		style.textContent = await inlined(css, path, new Set([path]));
		el.parentNode.insertBefore(style, el);
	}
	for (const el of elementsOf(doc)) {
		if (nameOf(el) !== "style") continue;
		el.textContent = await inlined(el.textContent ?? "", sectionPath, new Set());
	}

	for (const el of elementsOf(doc)) {
		const tag = nameOf(el);
		if (REMOVE.has(tag)) el.parentNode?.removeChild(el);
	}
	for (const el of elementsOf(doc).reverse()) {
		if (UNWRAP.has(nameOf(el))) unwrap(el);
	}
	for (const el of elementsOf(doc)) scrubAttributes(el);

	if (mime === "application/xhtml+xml") rewrapForeignRoot(doc);
	const html = doc.documentElement;
	let head = Array.from(html?.children ?? []).find((el) => nameOf(el) === "head") ?? null;
	if (html && !head) {
		head = createElement(doc, mime, "head");
		html.insertBefore(head, html.firstChild);
	}
	// A meta CSP covers only fetches after it, so the head must precede every body style.
	if (head && html && html.firstChild !== head) html.insertBefore(head, html.firstChild);
	if (head) {
		const csp = createElement(doc, mime, "meta");
		csp.setAttribute("http-equiv", "Content-Security-Policy");
		csp.setAttribute("content", SECTION_CSP);
		head.insertBefore(csp, head.firstChild);
	}
}

function isXhtml(el: Element | null | undefined, name: string): boolean {
	return !!el && el.namespaceURI === XHTML_NS && nameOf(el) === name;
}

/**
 * A meta CSP counts only in a real HTML head. A section whose root is not an
 * XHTML `html` (a null-namespace one, say) moves into a fresh XHTML root, its
 * head and body contents included.
 */
function rewrapForeignRoot(doc: Document): void {
	const old = doc.documentElement;
	if (!old) return;
	const children = Array.from(old.children);
	const oldHead = children.find((el) => nameOf(el) === "head");
	if (isXhtml(old, "html") && (!oldHead || isXhtml(oldHead, "head"))) return;
	const html = doc.createElementNS(XHTML_NS, "html");
	const head = doc.createElementNS(XHTML_NS, "head");
	const body = doc.createElementNS(XHTML_NS, "body");
	html.append(head, body);
	const copyAttributes = (from: Element, to: Element) => {
		for (const attr of Array.from(from.attributes)) {
			if (attr.name !== "xmlns" && !attr.name.startsWith("xmlns:"))
				to.setAttributeNS(attr.namespaceURI, attr.name, attr.value);
		}
	};
	copyAttributes(old, html);
	doc.replaceChild(html, old);
	for (const child of Array.from(old.childNodes)) {
		const el = child.nodeType === 1 ? (child as Element) : null;
		const name = el ? nameOf(el) : "";
		if (el && (name === "head" || name === "body")) {
			if (name === "body") copyAttributes(el, body);
			(name === "head" ? head : body).append(...Array.from(el.childNodes));
		} else {
			body.append(child);
		}
	}
}

export function sectionBody(doc: Document): Element | null {
	const html = doc.documentElement;
	if (!html) return null;
	return Array.from(html.children).find((el) => nameOf(el) === "body") ?? null;
}
