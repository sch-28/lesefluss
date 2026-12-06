/** The RSVP word is drawn at this multiple of the reader font size. */
export const FOCAL_FONT_MULTIPLIER = 2;

/** Courier New's advance plus the word's 0.02em letter spacing, with a little room to spare. */
const FOCAL_ADVANCE_EM = 0.65;
/** The share of the column the word may take on each side of the focal letter. */
const FOCAL_SIDE_ROOM = 0.96;

/** Below this the shrunk word is too small to read; it wraps across the column instead. */
const FOCAL_MIN_CQW = 4;

/**
 * How the focal word fits the column: at its own size, smaller where it would
 * run past the column on either side of the focal letter at `xOffset` percent,
 * or, too long to shrink legibly, wrapped at the smallest size.
 */
export function focalWordFit(
	length: number,
	orpIndex: number,
	xOffset: number,
): { fontSize: string; wraps: boolean } {
	const left = (xOffset * FOCAL_SIDE_ROOM) / ((orpIndex + 0.5) * FOCAL_ADVANCE_EM);
	const right =
		((100 - xOffset) * FOCAL_SIDE_ROOM) / ((length - orpIndex - 0.5) * FOCAL_ADVANCE_EM);
	const fit = Math.min(left, right);
	const wraps = fit < FOCAL_MIN_CQW;
	return { fontSize: `min(1em, ${(wraps ? FOCAL_MIN_CQW : fit).toFixed(2)}cqw)`, wraps };
}
