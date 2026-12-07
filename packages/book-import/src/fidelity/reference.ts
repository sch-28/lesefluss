import JSZip from "jszip";

/**
 * What a reader of the source sees, taken straight from the EPUB's spine
 * files without the importer: the yardstick the fidelity metrics hold the
 * converted text against. Deliberately small and CSS-blind, so it cannot
 * share a bug with the converter.
 */
export interface Reference {
	/** Source text with a newline wherever a block or `<br>` ends a word. */
	text: string;
	/** Ruby annotations (`rt`, `rtc`), in order: they are markup, not canonical text. */
	ruby: string[];
	/** Where each spine file's text starts in `text`, for naming the place of a loss. */
	sections: { start: number; href: string }[];
}

const SKIP = new Set(["script", "style", "template", "head", "title", "rp"]);

const BLOCK_TAGS = new Set([
	"address",
	"article",
	"aside",
	"blockquote",
	"body",
	"br",
	"caption",
	"center",
	"dd",
	"details",
	"dialog",
	"div",
	"dl",
	"dt",
	"fieldset",
	"figcaption",
	"figure",
	"footer",
	"form",
	"h1",
	"h2",
	"h3",
	"h4",
	"h5",
	"h6",
	"header",
	"hgroup",
	"hr",
	"li",
	"main",
	"nav",
	"ol",
	"p",
	"pre",
	"section",
	"summary",
	"table",
	"tbody",
	"td",
	"tfoot",
	"th",
	"thead",
	"tr",
	"ul",
]);

const XML_WS = /[ \t\n\r\f]+/g;

function walk(node: Node, out: { text: string; ruby: string[] }): void {
	if (node.nodeType === 3 || node.nodeType === 4) {
		out.text += node.nodeValue ?? "";
		return;
	}
	if (node.nodeType !== 1) return;
	const el = node as Element;
	const tag = el.localName.toLowerCase();
	if (SKIP.has(tag)) return;
	if (tag === "rt" || tag === "rtc") {
		const annotation = (el.textContent ?? "").replace(XML_WS, " ").trim();
		if (annotation) out.ruby.push(annotation);
		return;
	}
	if (tag === "math") {
		const display = el.getAttribute("display") === "block";
		if (display) out.text += "\n";
		out.text += ` ${el.getAttribute("alttext") ?? el.textContent ?? ""} `;
		if (display) out.text += "\n";
		return;
	}
	const block = BLOCK_TAGS.has(tag);
	if (block) out.text += "\n";
	for (const child of Array.from(el.childNodes)) walk(child, out);
	if (block) out.text += "\n";
}

function resolve(base: string, href: string): string {
	const parts = base.split("/").slice(0, -1);
	for (const seg of decodeURIComponent(href.split("#")[0]).split("/")) {
		if (seg === "..") parts.pop();
		else if (seg && seg !== ".") parts.push(seg);
	}
	return parts.join("/");
}

function parseMarkup(parser: DOMParser, raw: string): Document {
	// Only the body is read; dropping the head keeps a DOM implementation from fetching its stylesheets.
	const source = raw.replace(/<head[\s>][\s\S]*?<\/head>/i, "");
	const xml = parser.parseFromString(source, "application/xhtml+xml");
	if (!xml.getElementsByTagName("parsererror").length) return xml;
	return parser.parseFromString(source, "text/html");
}

/** The reference text of every spine item except the EPUB 3 navigation document. */
export async function referenceOfEpub(
	bytes: ArrayBuffer | Uint8Array,
	parser: DOMParser = new DOMParser(),
): Promise<Reference> {
	const zip = await JSZip.loadAsync(bytes);
	const container = await zip.file("META-INF/container.xml")?.async("string");
	if (!container) throw new Error("no META-INF/container.xml");
	const opfPath = parser
		.parseFromString(container, "application/xml")
		.getElementsByTagName("rootfile")[0]
		?.getAttribute("full-path");
	if (!opfPath) throw new Error("no rootfile in container.xml");
	const opfText = await zip.file(opfPath)?.async("string");
	if (!opfText) throw new Error(`no package document at ${opfPath}`);
	const opf = parser.parseFromString(opfText, "application/xml");

	const manifest = new Map<string, { href: string; nav: boolean }>();
	for (const item of Array.from(opf.getElementsByTagName("item"))) {
		const id = item.getAttribute("id");
		const href = item.getAttribute("href");
		if (!id || !href) continue;
		const nav = (item.getAttribute("properties") ?? "").split(XML_WS).includes("nav");
		manifest.set(id, { href: resolve(opfPath, href), nav });
	}

	const out = { text: "", ruby: [] as string[] };
	const sections: Reference["sections"] = [];
	for (const ref of Array.from(opf.getElementsByTagName("itemref"))) {
		const item = manifest.get(ref.getAttribute("idref") ?? "");
		if (!item || item.nav) continue;
		const source = await zip.file(item.href)?.async("string");
		if (source === undefined) continue;
		const doc = parseMarkup(parser, source);
		const body = doc.getElementsByTagName("body")[0] ?? doc.documentElement;
		sections.push({ start: out.text.length, href: item.href });
		walk(body, out);
		out.text += "\n";
	}
	return { text: out.text, ruby: out.ruby, sections };
}
