import type { StripRange } from "./use-strip-range";

/** Pages kept drawn past the screen's edge in the way the strip moves, and against it. */
export const STRIP_AHEAD = 5;
export const STRIP_BEHIND = 1;

const run = (from: number, step: 1 | -1, count: number, pageCount: number) => {
	const pages: number[] = [];
	for (let i = 0, page = from; i < count && page >= 0 && page < pageCount; i++, page += step)
		pages.push(page);
	return pages;
};

/**
 * The strip's pages to draw: `visible` at once, the middle first, then `around`
 * in order, the pages ahead before the one behind. As many pages stay drawn
 * whatever the screen shows: fewer ahead when more are on screen. While the
 * strip moves only its middle page is visible and one page draws at a time
 * (`maxDraws`): the others it may leave before they are drawn. Zoomed, each page costs up to the area cap: one either side.
 */
export function stripWindow(
	{ first, middle, last, heading, isMoving }: StripRange,
	pageCount: number,
	isZoomed: boolean,
): { visible: number[]; around: number[]; maxDraws?: number } {
	const [edge, back] = heading > 0 ? [last, first] : [first, last];
	const onScreen = [
		middle,
		...run(middle + heading, heading, Math.abs(edge - middle), pageCount),
		...run(middle - heading, -heading as 1 | -1, Math.abs(back - middle), pageCount),
	];
	const ahead = isZoomed ? 1 : Math.max(1, STRIP_AHEAD + 1 - onScreen.length);
	const around = [
		...run(edge + heading, heading, ahead, pageCount),
		...run(back - heading, -heading as 1 | -1, STRIP_BEHIND, pageCount),
	];
	return isMoving
		? { visible: [middle], around: [...onScreen.slice(1), ...around], maxDraws: 1 }
		: { visible: onScreen, around };
}
