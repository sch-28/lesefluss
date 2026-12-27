/** Each character's width in `fontFamily`, in any unit, or null where nothing can measure it. */
export type MeasureChars = (chars: readonly string[], fontFamily: string) => number[] | null;

const MEASURE_PX = 100;
let measureContext: CanvasRenderingContext2D | null | undefined;
const widthCache = new Map<string, number>();

/**
 * The browser's widths for the font pdf.js names for the run: a proportional font's
 * narrow and wide letters, where an even split puts a word's box a letter off (LESE-413.8).
 */
export const measureWithCanvas: MeasureChars = (chars, fontFamily) => {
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

/** What pdf.js says of a page's fonts, by name; ascent and descent in font sizes, descent below 0. */
export type FontStyles =
	| Record<string, { fontFamily: string; ascent?: number; descent?: number }>
	| undefined;
export type FontRun = { text: string; font: string };

export const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);

/** The run's characters' widths in the font pdf.js names for it, where they can be measured. */
export function advancesOf(run: FontRun, styles: FontStyles, measure: MeasureChars) {
	const family = styles?.[run.font]?.fontFamily;
	return family ? measure([...run.text], family) : null;
}
