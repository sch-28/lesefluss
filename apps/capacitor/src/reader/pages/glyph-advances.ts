import type { PageRect, PageRun } from "./page-content";

/** Each character's width in `fontFamily`, in any unit, or null where nothing can measure it. */
export type MeasureChars = (chars: readonly string[], fontFamily: string) => number[] | null;

const MEASURE_PX = 100;
let measureContext: CanvasRenderingContext2D | null | undefined;
const widthCache = new Map<string, number>();

/**
 * The browser's widths for the font pdf.js names for the run: a proportional font's
 * narrow and wide letters, where an even split puts a word's box a letter off (LESE-413.8).
 */
const measureWithCanvas: MeasureChars = (chars, fontFamily) => {
	if (measureContext === undefined) {
		try {
			measureContext =
				typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
		} catch {
			measureContext = null;
		}
	}
	const context = measureContext;
	if (!context) return null;
	context.font = `${MEASURE_PX}px ${fontFamily}`;
	return chars.map((char) => {
		const key = `${fontFamily}\u0000${char}`;
		let width = widthCache.get(key);
		if (width === undefined) {
			width = context.measureText(char).width;
			widthCache.set(key, width);
		}
		return width;
	});
};

/** A run with its characters' advances in the font pdf.js names for it, where they can be measured. */
export function pageRun(
	run: { text: string; font: string },
	rect: PageRect,
	styles: Record<string, { fontFamily: string }> | undefined,
	measure: MeasureChars = measureWithCanvas,
): PageRun {
	const family = styles?.[run.font]?.fontFamily;
	const advances = family ? measure([...run.text], family) : null;
	return advances ? { text: run.text, rect, advances } : { text: run.text, rect };
}

/** Each character's left edge and width in the run, by its advances where they fit the text. */
export function glyphsOf(run: PageRun, chars: readonly string[]): { x0: number; width: number }[] {
	const { advances } = run;
	const total = advances?.length === chars.length ? advances.reduce((sum, a) => sum + a, 0) : 0;
	const shares =
		advances && total > 0 ? advances.map((a) => a / total) : chars.map(() => 1 / chars.length);
	let x0 = run.rect.x;
	return shares.map((share) => {
		const glyph = { x0, width: run.rect.width * share };
		x0 += glyph.width;
		return glyph;
	});
}
