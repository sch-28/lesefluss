import {
	advancesOf,
	type FontRun,
	type FontStyles,
	type MeasureChars,
	measureWithCanvas,
	sum,
} from "./char-widths";
import { leaderFilled } from "./leader-dots";
import type { PageRect, PageRun } from "./page-content";

/**
 * A run with its characters' advances in the font pdf.js names for it, where they can be measured.
 * `scale`: the run's shown width per measured one, 0 where unknown.
 */
export function pageRun(
	run: FontRun & { width: number },
	rect: PageRect,
	styles: FontStyles,
	measure: MeasureChars = measureWithCanvas,
	scale = 0,
): PageRun {
	const measured = advancesOf(run, styles, measure);
	if (!measured) return { text: run.text, rect };
	const advances = leaderFilled(run.text, measured, scale > 0 ? run.width / scale : 0);
	return { text: run.text, rect, advances };
}

/** Each character's left edge and width in the run, by its advances where they fit the text. */
export function glyphsOf(run: PageRun, chars: readonly string[]): { x0: number; width: number }[] {
	const { advances } = run;
	const total = advances?.length === chars.length ? sum(advances) : 0;
	const shares =
		advances && total > 0 ? advances.map((a) => a / total) : chars.map(() => 1 / chars.length);
	let x0 = run.rect.x;
	return shares.map((share) => {
		const glyph = { x0, width: run.rect.width * share };
		x0 += glyph.width;
		return glyph;
	});
}
