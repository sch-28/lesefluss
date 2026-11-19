import JSZip from "jszip";

export class FixedLayoutError extends Error {
	constructor() {
		super("FIXED_LAYOUT: pre-paginated EPUBs are not imported");
	}
}

export type SpineDoc = {
	href: string;
	html: string;
	mime: "application/xhtml+xml" | "text/html";
	/** Body text before sanitizing, so fallback text of removed object/iframe/embed counts as lost. */
	sourceText: string;
};

export type EpubSource = {
	docs: SpineDoc[];
	/** Spine idrefs with no manifest item or no file. */
	skipped: string[];
	/** Blob URLs of the book's images by zip path; revoke with `dispose`. */
	dispose(): void;
};

/**
 * No script runs in the book, nothing loads from the network: the CSP below
 * goes into every document, and the documents load into an iframe sandboxed
 * without allow-scripts.
 */
const CSP =
	"default-src 'none'; style-src 'unsafe-inline'; img-src blob: data:; font-src blob: data:";

const IMAGE_TYPES: Record<string, string> = {
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	png: "image/png",
	gif: "image/gif",
	svg: "image/svg+xml",
	webp: "image/webp",
};

export function resolvePath(base: string, href: string): string {
	const clean = decodeURIComponent(href.split("#")[0].split("?")[0]);
	if (/^[a-z][a-z0-9+.-]*:/i.test(clean)) return "";
	const parts = (
		clean.startsWith("/") ? clean.slice(1) : `${base.replace(/[^/]*$/, "")}${clean}`
	).split("/");
	const out: string[] = [];
	for (const p of parts) {
		if (p === "..") out.pop();
		else if (p !== "." && p !== "") out.push(p);
	}
	return out.join("/");
}

function parseXml(text: string): Document {
	return new DOMParser().parseFromString(text, "application/xml");
}

/** Book-wide pre-paginated, every spine item pre-paginated, or Apple's fixed-layout option. */
export function isFixedLayout(opf: Document, appleOptions: string | null = null): boolean {
	for (const meta of Array.from(opf.getElementsByTagName("meta"))) {
		const prop = meta.getAttribute("property") ?? meta.getAttribute("name");
		const value = (meta.textContent || meta.getAttribute("content") || "").trim();
		if (prop === "rendition:layout" && value === "pre-paginated") return true;
	}
	const itemrefs = Array.from(opf.getElementsByTagName("itemref"));
	if (
		itemrefs.length > 0 &&
		itemrefs.every((r) =>
			/(^|\s)rendition:layout-pre-paginated(\s|$)/.test(r.getAttribute("properties") ?? ""),
		)
	)
		return true;
	return (
		appleOptions !== null &&
		/<option[^>]*name=["']fixed-layout["'][^>]*>\s*true\s*</i.test(appleOptions)
	);
}

/** CSS with every url() but blob ones neutralized and @import removed. */
export function sanitizeCss(css: string, rewrite: (url: string) => string | null): string {
	return css
		.replace(/@import[^;]*;/gi, "")
		.replace(/url\(\s*(['"]?)([^'")]*)\1\s*\)/gi, (_m, _q, url: string) => {
			const blob = rewrite(url);
			return blob ? `url("${blob}")` : "none";
		});
}

function textOf(doc: Document): string {
	const body = doc.body ?? doc.getElementsByTagName("body")[0];
	if (!body) return "";
	const copy = body.cloneNode(true) as Element;
	for (const el of Array.from(copy.querySelectorAll("script, style, template"))) el.remove();
	return copy.textContent ?? "";
}

export async function openEpub(bytes: ArrayBuffer): Promise<EpubSource> {
	const zip = await JSZip.loadAsync(bytes);
	const read = (path: string) => zip.file(path)?.async("string") ?? Promise.resolve(null);
	const container = await read("META-INF/container.xml");
	if (!container) throw new Error("no container.xml");
	const opfPath = parseXml(container)
		.getElementsByTagName("rootfile")[0]
		?.getAttribute("full-path");
	if (!opfPath) throw new Error("no rootfile");
	const opfText = await read(opfPath);
	if (!opfText) throw new Error("no opf");
	const opf = parseXml(opfText);
	const appleOptions = await read("META-INF/com.apple.ibooks.display-options.xml");
	if (isFixedLayout(opf, appleOptions)) throw new FixedLayoutError();

	const manifest = new Map<string, { href: string; type: string }>();
	for (const item of Array.from(opf.getElementsByTagName("item"))) {
		manifest.set(item.getAttribute("id") ?? "", {
			href: resolvePath(opfPath, item.getAttribute("href") ?? ""),
			type: item.getAttribute("media-type") ?? "",
		});
	}

	const blobs = new Map<string, string>();
	const blobFor = async (path: string) => {
		const cached = blobs.get(path);
		if (cached) return cached;
		const ext = path.split(".").pop()?.toLowerCase() ?? "";
		const file = zip.file(path);
		if (!file) return null;
		const type = IMAGE_TYPES[ext] ?? (/^(woff2?|ttf|otf)$/.test(ext) ? `font/${ext}` : null);
		if (!type) return null;
		const url = URL.createObjectURL(new Blob([await file.async("arraybuffer")], { type }));
		blobs.set(path, url);
		return url;
	};
	const cssWithBlobs = async (css: string, cssPath: string) => {
		const urls = new Map<string, string | null>();
		for (const m of css.matchAll(/url\(\s*(['"]?)([^'")]*)\1\s*\)/gi)) {
			urls.set(m[2], await blobFor(resolvePath(cssPath, m[2])));
		}
		return sanitizeCss(css, (u) => urls.get(u) ?? null);
	};

	const docs: SpineDoc[] = [];
	const skipped: string[] = [];
	for (const ref of Array.from(opf.getElementsByTagName("itemref"))) {
		const idref = ref.getAttribute("idref") ?? "";
		const item = manifest.get(idref);
		const text = item ? await read(item.href) : null;
		if (!item || text === null) {
			skipped.push(idref);
			continue;
		}
		let mime: SpineDoc["mime"] = "application/xhtml+xml";
		let doc = new DOMParser().parseFromString(text, mime);
		if (doc.getElementsByTagName("parsererror").length > 0) {
			mime = "text/html";
			doc = new DOMParser().parseFromString(text, mime);
		}
		const sourceText = textOf(doc);
		for (const el of Array.from(doc.querySelectorAll("script, base, iframe, object, embed")))
			el.remove();
		for (const el of Array.from(doc.querySelectorAll("*"))) {
			for (const attr of Array.from(el.attributes)) {
				if (/^on/i.test(attr.name)) el.removeAttribute(attr.name);
			}
		}
		const head = doc.head ?? doc.documentElement.insertBefore(doc.createElement("head"), doc.body);
		for (const style of Array.from(doc.querySelectorAll("style"))) {
			style.textContent = await cssWithBlobs(style.textContent ?? "", item.href);
		}
		for (const link of Array.from(doc.querySelectorAll("link"))) {
			const isSheet = /stylesheet/i.test(link.getAttribute("rel") ?? "");
			const path = resolvePath(item.href, link.getAttribute("href") ?? "");
			link.remove();
			const css = isSheet && path ? await read(path) : null;
			if (css === null) continue;
			const style = doc.createElement("style");
			style.textContent = await cssWithBlobs(css, path);
			head.append(style);
		}
		for (const el of Array.from(doc.querySelectorAll("[style]"))) {
			el.setAttribute(
				"style",
				sanitizeCss(el.getAttribute("style") ?? "", () => null),
			);
		}
		for (const el of Array.from(doc.querySelectorAll("img, image, video, audio, source"))) {
			for (const name of ["src", "href", "xlink:href", "srcset", "poster"]) {
				const value = el.getAttribute(name);
				if (value === null) continue;
				const blob = name === "srcset" ? null : await blobFor(resolvePath(item.href, value));
				if (blob) el.setAttribute(name, blob);
				else el.removeAttribute(name);
			}
			for (const attr of Array.from(el.attributes)) {
				if (attr.localName === "href" && attr.namespaceURI && !attr.value.startsWith("blob:")) {
					const blob = await blobFor(resolvePath(item.href, attr.value));
					if (blob) el.setAttributeNS(attr.namespaceURI, attr.name, blob);
					else el.removeAttributeNS(attr.namespaceURI, attr.localName);
				}
			}
		}
		const meta = doc.createElementNS(doc.documentElement.namespaceURI, "meta");
		meta.setAttribute("http-equiv", "Content-Security-Policy");
		meta.setAttribute("content", CSP);
		head.prepend(meta);
		const html =
			mime === "text/html"
				? `<!DOCTYPE html>${doc.documentElement.outerHTML}`
				: new XMLSerializer().serializeToString(doc);
		docs.push({ href: item.href, html, mime, sourceText });
	}
	return {
		docs,
		skipped,
		dispose() {
			for (const url of blobs.values()) URL.revokeObjectURL(url);
		},
	};
}
