import type { PageColours } from "@lesefluss/core";

/** How shown pages are drawn on screen: a CSS filter over the pixels, which the file never sees. */
export type PageLook = { colours: PageColours | null; contrast: number; brightness: number };

export const ORIGINAL_LOOK: PageLook = Object.freeze({
	colours: null,
	contrast: 100,
	brightness: 100,
});

// ui-rules-allow: hex-colour -- the sepia paper tint multiplied over a page, the same in every theme
export const SEPIA_PAPER = "#f4e8d0";
/** Below 1 so dark paper is not pure black and light text not pure white. */
const DARK_INVERT = 0.9;
/** A page counts as paper when at least this share of it is light and grey. */
const PAPER_SHARE = 0.6;
/** Loose enough for a dim grey or yellowed scan to count as paper. */
const LIGHT_LUMA = 150;
const GREY_SPREAD = 60;

/**
 * The CSS filter for one page. Dark inverts light paper and dark text and turns
 * the hues back, so a red stays roughly red; a picture page keeps its colours
 * and takes only contrast and brightness. Brightness comes after the invert, so
 * more brightness lightens the page as the reader sees it.
 */
export function pageFilter(look: PageLook, isPaper: boolean): string {
	const parts: string[] = [];
	if (look.colours === "dark" && isPaper)
		parts.push(`invert(${DARK_INVERT})`, "hue-rotate(180deg)");
	if (look.contrast !== 100) parts.push(`contrast(${look.contrast}%)`);
	if (look.brightness !== 100) parts.push(`brightness(${look.brightness}%)`);
	return parts.join(" ");
}

/** Whether sampled RGBA pixels are mostly light grey paper rather than a picture. */
export function isPaperPixels(rgba: Uint8ClampedArray): boolean {
	let paper = 0;
	const count = Math.floor(rgba.length / 4);
	if (count === 0) return false;
	for (let i = 0; i < count * 4; i += 4) {
		const r = rgba[i] ?? 0;
		const g = rgba[i + 1] ?? 0;
		const b = rgba[i + 2] ?? 0;
		const luma = 0.299 * r + 0.587 * g + 0.114 * b;
		if (luma >= LIGHT_LUMA && Math.max(r, g, b) - Math.min(r, g, b) <= GREY_SPREAD) paper++;
	}
	return paper / count >= PAPER_SHARE;
}

const SAMPLE_SIDE = 32;
const paperOf = new WeakMap<HTMLElement, boolean>();

/**
 * Whether a drawn page is paper, sampled once per drawing. A fixed-layout EPUB
 * page counts as paper unless it holds no text; a picture whose pixels cannot be
 * read keeps its colours.
 */
export function isPaperPage(element: HTMLElement): boolean {
	const known = paperOf.get(element);
	if (known !== undefined) return known;
	let isPaper = element.dataset.pictureOnly === undefined;
	if (element instanceof HTMLCanvasElement || element instanceof HTMLImageElement) {
		try {
			const sample = document.createElement("canvas");
			sample.width = sample.height = SAMPLE_SIDE;
			const ctx = sample.getContext("2d", { willReadFrequently: true });
			// An image's width is its own until it is laid out, 0 once released.
			if (!ctx || element.width === 0 || element.height === 0) isPaper = false;
			else {
				ctx.drawImage(element, 0, 0, SAMPLE_SIDE, SAMPLE_SIDE);
				isPaper = isPaperPixels(ctx.getImageData(0, 0, SAMPLE_SIDE, SAMPLE_SIDE).data);
			}
		} catch {
			isPaper = false;
		}
	}
	paperOf.set(element, isPaper);
	return isPaper;
}
