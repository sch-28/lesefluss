import {
	advancesOf,
	type FontRun,
	type FontStyles,
	type MeasureChars,
	measureWithCanvas,
	sum,
} from "./char-widths";

/** Dots that lead to a page number: the file spaces them to fill the line, the words before them not. */
const LEADER = /(?:[.\u00b7]\s+){3,}/;

/** Each font's shown width per measured one at font size 1, from the page's runs without leader dots. */
export function fontScales(
	lines: readonly { height: number; runs: readonly (FontRun & { width: number })[] }[],
	styles: FontStyles,
	measure: MeasureChars = measureWithCanvas,
): Map<string, number> {
	const totals = new Map<string, { shown: number; measured: number }>();
	if (!lines.some((line) => line.runs.some((run) => LEADER.test(run.text)))) return new Map();
	for (const { height, runs } of lines)
		for (const run of runs) {
			if (!run.text.trim() || LEADER.test(run.text)) continue;
			const total = totals.get(run.font) ?? { shown: 0, measured: 0 };
			total.shown += run.width;
			total.measured += sum(advancesOf(run, styles, measure) ?? []) * height;
			totals.set(run.font, total);
		}
	return new Map(
		[...totals].flatMap(([font, { shown, measured }]) =>
			measured > 0 ? [[font, shown / measured] as const] : [],
		),
	);
}

/** The advances with the leader dots taking what `total` leaves over beside the words. */
export function leaderFilled(text: string, advances: number[], total: number): number[] {
	const match = LEADER.exec(text);
	if (!match || !(total > 0)) return advances;
	const from = [...text.slice(0, match.index)].length;
	const to = from + [...match[0]].length;
	const dots = sum(advances.slice(from, to));
	const room = total - (sum(advances) - dots);
	if (room <= 0 || dots <= 0) return advances;
	return advances.map((a, i) => (i >= from && i < to ? (a * room) / dots : a));
}
