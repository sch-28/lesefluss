import { COVER_MAX_SIDE, coverDataUrl, encodeCover } from "../utils/cover-image";
import { fitWithin } from "../utils/image-analysis";
import type { FixedLayoutPageSize } from "./fxl-page";

/**
 * A text page as an SVG image: its sanitized document inside a `foreignObject`
 * on white paper. An image runs no script and loads nothing outside itself, so
 * the page's data: URLs are all it can show; its own CSP meta is left out, as
 * inside an image it would only block the inline styles.
 */
export function textPageSvg(html: string, size: FixedLayoutPageSize, parser: DOMParser): string {
	const doc = parser.parseFromString(html, "text/html");
	for (const meta of Array.from(doc.querySelectorAll("meta"))) meta.remove();
	const page = new XMLSerializer().serializeToString(doc.documentElement);
	const { width, height } = size;
	return (
		`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">` +
		`<rect width="100%" height="100%" fill="#ffffff"/>` +
		`<foreignObject x="0" y="0" width="${width}" height="${height}">${page}</foreignObject></svg>`
	);
}

/**
 * The first text page of a fixed-layout EPUB drawn as its cover. Needs a DOM
 * that draws (the import's main thread); a cover is cosmetic, so any failure,
 * including a canvas the platform taints, leaves none.
 */
export async function renderTextPageCover(
	html: string,
	size: FixedLayoutPageSize,
): Promise<string | null> {
	if (typeof document === "undefined" || typeof Image !== "function") return null;
	try {
		const image = new Image();
		image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(textPageSvg(html, size, new DOMParser()))}`;
		await image.decode();
		const encoded = await encodeCover(image, fitWithin(size, COVER_MAX_SIDE));
		return encoded ? coverDataUrl(encoded) : null;
	} catch {
		return null;
	}
}
