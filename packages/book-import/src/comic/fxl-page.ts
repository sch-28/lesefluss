import { decodeCssEscapes, stripComments } from "../convert/sanitize";
import { arrayBufferToBase64 } from "../utils/encoding";
import { ImportLimitError } from "../utils/import-limits";
import { MAX_PAGE_PIXELS, pageImageOf } from "./page-image";

/** A fixed-layout page's own size in CSS px, from its viewport. */
export type FixedLayoutPageSize = { width: number; height: number };

/**
 * The frame's own policy, first in its head. With `sandbox=""` and nothing
 * but data: resources, a page can neither run a script nor load anything
 * (spike LESE-263.6: 0 requests on Chromium 148 and Android Chrome 124).
 */
export const FXL_FRAME_CSP =
	"default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline' data:; base-uri 'none'; form-action 'none'";

/** All images, fonts and stylesheets one page inlines, together. */
export const FXL_PAGE_RESOURCE_BYTES = 48 * 1024 * 1024;
/** Each reference writes its data: URL again, so the page's output is bounded apart from what it reads. */
export const FXL_PAGE_OUTPUT_CHARS = Math.ceil((FXL_PAGE_RESOURCE_BYTES * 4) / 3) + 1024 * 1024;
const MAX_RESOURCES = 500;
const MAX_STYLESHEETS = 32;
const MAX_ELEMENTS = 20_000;
const VIEWPORT_MAX_PX = 10_000;

/** Kept with their content; any other element is dropped with everything in it. */
const HTML_ELEMENTS = new Set(
	(
		"div span p h1 h2 h3 h4 h5 h6 br hr img em strong b i u s small big sub sup ul ol li dl dt dd " +
		"table thead tbody tfoot tr td th caption colgroup col section article aside header footer main nav " +
		"figure figcaption blockquote pre code q cite abbr mark ruby rt rp rb bdi bdo wbr time address center"
	).split(" "),
);
const SVG_ELEMENTS = new Set(
	(
		"svg g defs path rect circle ellipse line polyline polygon text tspan image lineargradient " +
		"radialgradient stop clippath mask pattern title desc"
	).split(" "),
);
const VOID_ELEMENTS = new Set(["br", "hr", "img", "wbr", "col"]);
/** `<a>` keeps its content as a span: a page never links anywhere. */
const AS_SPAN = new Set(["a", "font", "label"]);

const COMMON_ATTRIBUTES = new Set(["class", "id", "style", "title", "lang", "dir", "xml:lang"]);
const HTML_ATTRIBUTES = new Set(
	"alt width height colspan rowspan align valign border cellpadding cellspacing span start reversed value datetime".split(
		" ",
	),
);
const SVG_ATTRIBUTES = new Set(
	(
		"viewbox preserveaspectratio x y x1 y1 x2 y2 cx cy r rx ry fx fy dx dy d points transform width height " +
		"fill fill-opacity fill-rule stroke stroke-width stroke-opacity stroke-linecap stroke-linejoin " +
		"stroke-dasharray stroke-dashoffset stroke-miterlimit opacity font-family font-size font-weight font-style " +
		"text-anchor dominant-baseline letter-spacing word-spacing offset stop-color stop-opacity gradientunits " +
		"gradienttransform spreadmethod clip-path clip-rule clippathunits mask maskunits maskcontentunits " +
		"patternunits patterncontentunits patterntransform visibility display"
	).split(" "),
);
/** Paint and reference values in an SVG attribute may only point inside the page. */
const LOCAL_REFERENCE = /^[ \t\n\r\f]*url\([ \t\n\r\f]*#[\w.-]+[ \t\n\r\f]*\)[ \t\n\r\f]*$/;

/** A resource of the book, by its archive path; null when the book has no such entry. */
export type ReadResource = (path: string) => Promise<Uint8Array | null>;

/**
 * A page's size from its `<meta name="viewport">`, null when it names none
 * or one past the bounds a page could have.
 */
export function viewportOf(doc: Document): FixedLayoutPageSize | null {
	for (const meta of Array.from(doc.querySelectorAll("*"))) {
		if (meta.localName !== "meta" || meta.getAttribute("name")?.toLowerCase() !== "viewport")
			continue;
		const size = parseViewport(meta.getAttribute("content") ?? "");
		if (size) return size;
	}
	return null;
}

/** `width=600, height=800` as the viewport meta and `rendition:viewport` write it. */
export function parseViewport(content: string): FixedLayoutPageSize | null {
	const value = (name: string) => {
		const match = content.match(new RegExp(`(?:^|[\\s,;])${name}\\s*=\\s*(\\d+(?:\\.\\d+)?)`, "i"));
		return match ? Number(match[1]) : Number.NaN;
	};
	const width = value("width");
	const height = value("height");
	const fits = (n: number) => n >= 1 && n <= VIEWPORT_MAX_PX;
	return fits(width) && fits(height) ? { width, height } : null;
}

/**
 * The page as a self-contained document for a `sandbox=""` frame: only an
 * allowlist of text, layout and picture elements and attributes is written
 * out, links become plain text, and every image, font and stylesheet the page
 * uses is read from the book and inlined as a data: URL. Anything that could
 * reach outside, a nested frame, a preconnect hint or a remote URL, is never
 * written. Throws an `ImportLimitError` when the page needs more than
 * `FXL_PAGE_RESOURCE_BYTES`, or writes its data: URLs out past
 * `FXL_PAGE_OUTPUT_CHARS`.
 */
export async function sanitizedPageHtml(
	doc: Document,
	docPath: string,
	size: FixedLayoutPageSize,
	read: ReadResource,
	resolve: (from: string, href: string | null | undefined) => string | null,
): Promise<string> {
	const resources = new Resources(read);
	const styles: string[] = [];
	let elements = 0;

	const css = (text: string, from: string) => rewriteCss(text, from, resources, resolve);
	const attributes = async (element: Element, isSvg: boolean): Promise<string> => {
		let out = "";
		for (const attribute of Array.from(element.attributes)) {
			const name = attribute.name.toLowerCase();
			const value = attribute.value;
			if (name === "style") {
				out += ` style="${escapeAttribute(await css(value, docPath))}"`;
				continue;
			}
			if (!COMMON_ATTRIBUTES.has(name) && !(isSvg ? SVG_ATTRIBUTES : HTML_ATTRIBUTES).has(name))
				continue;
			const decoded = decodeCssEscapes(value);
			if (/url\s*\(|image-set|src\s*\(/i.test(decoded) && !LOCAL_REFERENCE.test(decoded)) continue;
			out += ` ${name === "xml:lang" ? "lang" : attribute.name}="${escapeAttribute(value)}"`;
		}
		return out;
	};
	const imageSource = async (element: Element, isSvg: boolean): Promise<string | null> => {
		const href = isSvg
			? (element.getAttributeNS("http://www.w3.org/1999/xlink", "href") ??
				element.getAttribute("href"))
			: element.getAttribute("src");
		return resources.image(resolve(docPath, href));
	};

	const write = async (node: Node, inSvg: boolean): Promise<string> => {
		if (node.nodeType === 3 || node.nodeType === 4) return escapeText(node.nodeValue ?? "");
		if (node.nodeType !== 1) return "";
		if (++elements > MAX_ELEMENTS) throw new ImportLimitError("IMPORT_TOO_LARGE");
		const element = node as Element;
		const name = element.localName.toLowerCase();
		if (name === "style") {
			styles.push(await css(element.textContent ?? "", docPath));
			return "";
		}
		if (name === "link") {
			await linkedStyle(element);
			return "";
		}
		const isSvg = inSvg || name === "svg";
		const children = async () => {
			let out = "";
			for (const child of Array.from(element.childNodes)) out += await write(child, isSvg);
			return out;
		};
		if (!isSvg && AS_SPAN.has(name))
			return `<span${await attributes(element, false)}>${await children()}</span>`;
		if (!(isSvg ? SVG_ELEMENTS : HTML_ELEMENTS).has(name)) return "";
		let open = `<${element.localName}${await attributes(element, isSvg)}`;
		if (name === "img" || (isSvg && name === "image")) {
			const source = await imageSource(element, isSvg);
			if (!source) return "";
			resources.written(source);
			open += isSvg ? ` href="${source}"` : ` src="${source}"`;
		}
		if (!isSvg && VOID_ELEMENTS.has(name)) return `${open}>`;
		return `${open}>${await children()}</${element.localName}>`;
	};
	const linkedStyle = async (link: Element) => {
		const rel = (link.getAttribute("rel") ?? "").toLowerCase().split(/\s+/);
		if (!rel.includes("stylesheet") || rel.includes("alternate")) return;
		if (styles.length >= MAX_STYLESHEETS) return;
		const path = resolve(docPath, link.getAttribute("href"));
		const bytes = path ? await resources.text(path) : null;
		if (bytes !== null && path) styles.push(await css(bytes, path));
	};

	const root = doc.documentElement;
	const head = Array.from(root.children).find((child) => child.localName === "head");
	const body = Array.from(root.children).find((child) => child.localName === "body");
	for (const element of head ? Array.from(head.children) : []) {
		const name = element.localName.toLowerCase();
		if (name === "style") styles.push(await css(element.textContent ?? "", docPath));
		else if (name === "link") await linkedStyle(element);
	}
	let content = "";
	for (const child of body ? Array.from(body.childNodes) : []) content += await write(child, false);
	const bodyAttributes = body ? await attributes(body, false) : "";
	const htmlAttributes = Array.from(root.attributes)
		.filter((attribute) => ["lang", "xml:lang", "dir"].includes(attribute.name.toLowerCase()))
		.map(
			(attribute) =>
				` ${attribute.name.toLowerCase() === "dir" ? "dir" : "lang"}="${escapeAttribute(attribute.value)}"`,
		)
		.join("");

	return (
		`<!doctype html><html${htmlAttributes}><head><meta charset="utf-8">` +
		`<meta http-equiv="Content-Security-Policy" content="${FXL_FRAME_CSP}">` +
		`<meta name="referrer" content="no-referrer">` +
		`<style>html{width:${size.width}px;height:${size.height}px;overflow:hidden}body{margin:0;overflow:hidden}</style>` +
		styles.map((style) => `<style>${style.replace(/</g, "\\3c ")}</style>`).join("") +
		`</head><body${bodyAttributes}>${content}</body></html>`
	);
}

/** The page's resources, each read once, all of them together under the page budget. */
class Resources {
	private readonly cache = new Map<string, Promise<string | null>>();
	private bytes = 0;
	private count = 0;
	private pixels = 0;
	private output = 0;

	constructor(private readonly read: ReadResource) {}

	private async load(path: string): Promise<Uint8Array | null> {
		if (++this.count > MAX_RESOURCES) throw new ImportLimitError("IMPORT_TOO_LARGE");
		const bytes = await this.read(path);
		if (!bytes) return null;
		this.bytes += bytes.byteLength;
		if (this.bytes > FXL_PAGE_RESOURCE_BYTES) throw new ImportLimitError("IMPORT_TOO_LARGE");
		return bytes;
	}

	private cached(key: string, work: () => Promise<string | null>) {
		let known = this.cache.get(key);
		if (!known) {
			known = work();
			this.cache.set(key, known);
		}
		return known;
	}

	/** The page's images decode at the size their headers name, so together they stay in one picture page's bound. */
	private fits({ width, height }: { width: number; height: number }): boolean {
		if (this.pixels + width * height > MAX_PAGE_PIXELS) return false;
		this.pixels += width * height;
		return true;
	}

	/** A raster image as a data: URL, by its own bytes; null for anything else. */
	image(path: string | null): Promise<string | null> {
		if (!path) return Promise.resolve(null);
		return this.cached(`image:${path}`, async () => {
			const bytes = await this.load(path);
			const image = bytes ? pageImageOf(bytes) : null;
			return bytes && image && this.fits(image.size) ? dataUrl(image.type, bytes) : null;
		});
	}

	/** An image or a font, for a CSS url(); null for anything else. */
	asset(path: string | null): Promise<string | null> {
		if (!path) return Promise.resolve(null);
		return this.cached(`asset:${path}`, async () => {
			const bytes = await this.load(path);
			if (!bytes) return null;
			const image = pageImageOf(bytes);
			if (image) return this.fits(image.size) ? dataUrl(image.type, bytes) : null;
			const font = fontTypeOf(bytes);
			return font ? dataUrl(font, bytes) : null;
		});
	}

	/** Counts one more copy of a data: URL in the page's output. */
	written(url: string): void {
		this.output += url.length;
		if (this.output > FXL_PAGE_OUTPUT_CHARS) throw new ImportLimitError("IMPORT_TOO_LARGE");
	}

	async text(path: string): Promise<string | null> {
		const bytes = await this.load(path);
		return bytes ? new TextDecoder().decode(bytes) : null;
	}
}

// Each run of white space is taken whole by a lookahead and its backreference (an atomic
// group): two adjacent `\s*` would otherwise backtrack quadratically on a long run.
const CSS_URL = /url\((?=(\s*))\1(?:"([^"]*)"|'([^']*)'|([^()"'\s]*))(?=(\s*))\5\)/gi;

/**
 * A stylesheet in which every url() becomes the book's own image or font as a
 * data: URL, or an empty one, after comments and escapes are undone (so an
 * escaped `u\72l(` counts). `@import` is dropped, an `image-set()` (whose bare
 * strings are URLs) and any other fetching function become `none`.
 */
async function rewriteCss(
	text: string,
	from: string,
	resources: Resources,
	resolve: (from: string, href: string | null | undefined) => string | null,
): Promise<string> {
	const css = decodeCssEscapes(stripComments(text))
		.replace(/[\uE000\uE001]/g, "")
		.replace(/@import[^;]*;?/gi, " ")
		.replace(/(?:-webkit-)?image-set\([^;}]*/gi, "none");
	const urls = new Map<string, string>();
	for (const match of css.matchAll(CSS_URL)) {
		const href = (match[2] ?? match[3] ?? match[4] ?? "").trim();
		if (urls.has(href)) continue;
		if (href.startsWith("#")) urls.set(href, href.replace(/["\\\n]/g, ""));
		else urls.set(href, (await resources.asset(resolve(from, href))) ?? "data:,");
	}
	// Only the URLs written here survive: each goes in as a placeholder, every other url( is
	// made inert, and only then the placeholders become data: URLs.
	const written: string[] = [];
	return css
		.replace(CSS_URL, (_whole, _space, a, b, c) => {
			const href = String(a ?? b ?? c ?? "").trim();
			const url = urls.get(href) ?? "data:,";
			resources.written(url);
			written.push(url);
			return `url("\uE000${written.length - 1}\uE001")`;
		})
		.replace(/(?:url|src|expression)\((?!"\uE000)/gi, "none(")
		.replace(/\uE000(\d+)\uE001/g, (_whole, i) => written[Number(i)]);
}

function fontTypeOf(bytes: Uint8Array): string | null {
	const tag = String.fromCharCode(...bytes.subarray(0, 4));
	if (tag === "wOFF") return "font/woff";
	if (tag === "wOF2") return "font/woff2";
	if (tag === "OTTO") return "font/otf";
	if (tag === "true" || (bytes[0] === 0 && bytes[1] === 1 && bytes[2] === 0 && bytes[3] === 0))
		return "font/ttf";
	return null;
}

const dataUrl = (type: string, bytes: Uint8Array) =>
	`data:${type};base64,${arrayBufferToBase64(bytes.slice().buffer)}`;

const escapeText = (text: string) =>
	text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escapeAttribute = (text: string) =>
	text.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
