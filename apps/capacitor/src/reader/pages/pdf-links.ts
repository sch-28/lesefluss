import { resolvePageIndex } from "@lesefluss/book-import/parsers/pdf";
import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import type { PageLink, PageRect } from "./page-content";

/** A crafted page can carry thousands of annotations; more links than this on one page are dropped. */
export const MAX_LINKS_PER_PAGE = 200;
const MAX_URL_CHARS = 2048;

/**
 * A link's web address when it is safe to offer: http or https only, never a
 * script, file, intent or app scheme, and no user name in front of the host,
 * which can make `https://bank.example@evil.example` read as the bank.
 */
export function webLinkOf(raw: unknown): string | null {
	if (typeof raw !== "string" || raw.length > MAX_URL_CHARS) return null;
	try {
		const url = new URL(raw);
		if (url.protocol !== "http:" && url.protocol !== "https:") return null;
		if (url.username || url.password) return null;
		return url.href;
	} catch {
		return null;
	}
}

type LinkAnnotation = {
	subtype?: unknown;
	rect?: unknown;
	url?: unknown;
	dest?: unknown;
};

const isRect = (rect: unknown): rect is [number, number, number, number] =>
	Array.isArray(rect) && rect.length === 4 && rect.every((n) => Number.isFinite(n));

const clampUnit = (n: number) => Math.min(1, Math.max(0, n));

/** The rect in page fractions, or null when nothing of it is on the page. */
function fractionsOf(
	corners: number[],
	viewport: { width: number; height: number },
): PageRect | null {
	const [x1 = 0, y1 = 0, x2 = 0, y2 = 0] = corners;
	const left = clampUnit(Math.min(x1, x2) / viewport.width);
	const right = clampUnit(Math.max(x1, x2) / viewport.width);
	const top = clampUnit(Math.min(y1, y2) / viewport.height);
	const bottom = clampUnit(Math.max(y1, y2) / viewport.height);
	if (right - left <= 0 || bottom - top <= 0) return null;
	return { x: left, y: top, width: right - left, height: bottom - top };
}

/**
 * The page's links that lead somewhere this reader can go: a page of the same
 * document, or a checked web address. Launch, JavaScript, file and named
 * actions are left out, as is a link whose target cannot be resolved.
 */
export async function linksOfPage(
	page: Pick<PDFPageProxy, "getAnnotations" | "getViewport">,
	doc: Pick<PDFDocumentProxy, "getDestination" | "getPageIndex" | "numPages">,
): Promise<PageLink[]> {
	const annotations = (await page.getAnnotations({ intent: "display" })) as LinkAnnotation[];
	const viewport = page.getViewport({ scale: 1 });
	// The cap counts links looked at, not kept: each unresolved one costs a worker round trip.
	const looked = annotations.filter((annotation) => annotation.subtype === "Link");
	const links = await Promise.all(
		looked.slice(0, MAX_LINKS_PER_PAGE).map(async (annotation): Promise<PageLink | null> => {
			if (!isRect(annotation.rect)) return null;
			const [x1, y1, x2, y2] = annotation.rect;
			const rect = fractionsOf(
				[...viewport.convertToViewportPoint(x1, y1), ...viewport.convertToViewportPoint(x2, y2)],
				viewport,
			);
			if (!rect) return null;
			const url = annotation.url === undefined ? null : webLinkOf(annotation.url);
			if (url) return { rect, target: { kind: "web", url } };
			if (typeof annotation.dest !== "string" && !Array.isArray(annotation.dest)) return null;
			const index = await resolvePageIndex(doc as PDFDocumentProxy, annotation.dest);
			const isInBook = index !== null && Number.isInteger(index) && index >= 0;
			return isInBook && index < doc.numPages
				? { rect, target: { kind: "page", page: index } }
				: null;
		}),
	);
	return links.filter((link) => link !== null);
}
