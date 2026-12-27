import type { FontStyles } from "./char-widths";

const MIN_ASCENT = 0.8;
const MIN_DESCENT = 0.22;
const MAX_DESCENT = 0.35;

/** How far a line's glyphs reach over and under its baseline, in font sizes: the most of its fonts, kept to what letters need. */
export function glyphExtent(runs: readonly { text: string; font: string }[], styles: FontStyles) {
	let [ascent, descent] = [MIN_ASCENT, MIN_DESCENT];
	for (const { text, font } of runs) {
		if (!text.trim()) continue;
		ascent = Math.max(ascent, styles?.[font]?.ascent || 0);
		descent = Math.max(descent, -(styles?.[font]?.descent || 0));
	}
	return { ascent: Math.min(ascent, 1), descent: Math.min(descent, MAX_DESCENT) };
}
