import { pixelsOf } from "./image-page";
import type { PageRect } from "./page-content";
import type { DrawnPage } from "./page-renderer";

/** Lighter than this (0–255) is paper. */
const PAPER = 225;
/** A row or column with more ink than this share holds content; less is a speck or scan dust. */
const SPECKS = 0.01;
/** Kept around the content found, as a share of the page's side: about 12 px at a desktop page height. */
const PADDING = 0.025;
/** A border thinner than this share of the side is not worth trimming. */
const LEAST_TRIM = 0.04;
/** Content filling less than this share of a side is too little to fill the screen by: a page number, a lone title. */
const LEAST_CONTENT = 0.35;

/**
 * The part of a page holding its content, as fractions, found in its pixels (RGBA rows):
 * rows and columns past the specks of a light border trimmed, a little padding kept.
 * Null for a blank page, and where neither side has a border worth trimming. A side with
 * too little content or too thin a border keeps its whole length.
 */
export function contentBox(
	pixels: Uint8ClampedArray,
	width: number,
	height: number,
): PageRect | null {
	if (width <= 0 || height <= 0) return null;
	const rows = new Uint32Array(height);
	const cols = new Uint32Array(width);
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const at = (y * width + x) * 4;
			const alpha = pixels[at + 3] / 255;
			const light = 255 - alpha * (255 - Math.min(pixels[at], pixels[at + 1], pixels[at + 2]));
			if (light >= PAPER) continue;
			rows[y]++;
			cols[x]++;
		}
	}
	const span = (counts: Uint32Array, across: number) => {
		const least = Math.max(2, Math.ceil(across * SPECKS));
		let first = -1;
		let last = -1;
		counts.forEach((count, i) => {
			if (count < least) return;
			if (first < 0) first = i;
			last = i;
		});
		if (first < 0) return null;
		const length = counts.length;
		const from = Math.max(0, first / length - PADDING);
		const to = Math.min(1, (last + 1) / length + PADDING);
		if (to - from < LEAST_CONTENT || 1 - (to - from) < LEAST_TRIM) return { from: 0, to: 1 };
		return { from, to };
	};
	const across = span(cols, height);
	const down = span(rows, width);
	if (!across || !down) return null;
	if (across.to - across.from === 1 && down.to - down.from === 1) return null;
	return {
		x: across.from,
		y: down.from,
		width: across.to - across.from,
		height: down.to - down.from,
	};
}

/** The content box of a drawn page, or null where its pixels cannot be read. */
export function contentOfDrawn(drawn: DrawnPage): PageRect | null {
	const shown = pixelsOf(drawn);
	if (!shown || typeof document === "undefined") return null;
	const canvas = document.createElement("canvas");
	canvas.width = shown.width;
	canvas.height = shown.height;
	try {
		const context = canvas.getContext("2d", { willReadFrequently: true });
		if (!context) return null;
		context.fillStyle = "white";
		context.fillRect(0, 0, shown.width, shown.height);
		context.drawImage(shown.image, 0, 0, shown.width, shown.height);
		const { data } = context.getImageData(0, 0, shown.width, shown.height);
		return contentBox(data, shown.width, shown.height);
	} catch {
		return null;
	} finally {
		canvas.width = 0;
		canvas.height = 0;
	}
}
