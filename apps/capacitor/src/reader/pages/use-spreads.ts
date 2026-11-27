import { useMemo } from "react";
import { nearestFirst } from "./layout/plan";
import {
	hasRoomForTwo,
	isWideSize,
	PORTRAIT_ASPECT,
	planSpreads,
	type Spread,
	type SpreadPlan,
	spreadPlan,
} from "./layout/spread-plan";
import { pageLabel, spreadLabel } from "./page-label";
import type { PageRenderer, PageSize } from "./page-renderer";
import type { Direction } from "./page-zoom";

export type SpreadOptions = { coverAlone: boolean; offset: boolean };

/**
 * What the page view shows at `current`: the spread holding it (or the page
 * alone), its pages left to right on screen, the pages kept drawn around it,
 * its label, and where a turn either way goes.
 */
export function useShownSpread(
	renderer: PageRenderer,
	current: number,
	options: SpreadOptions | null,
	direction: Direction,
	box: PageSize | null,
) {
	const plan = useSpreads(renderer, options, direction, box);
	const spread: Spread = plan ? plan.spreadOf(current) : [current];
	const around = plan
		? neighbourSpreads(plan, spread)
		: nearestFirst(current, renderer.pageCount, 1);
	const onScreen = direction === "rtl" ? [...spread].reverse() : [...spread];
	const last = renderer.pageCount - 1;
	const stepTo = (by: 1 | -1) =>
		plan ? plan.step(current, by) : Math.min(last, Math.max(0, current + by));
	const label =
		spread.length > 1
			? spreadLabel(spread[0], spread[spread.length - 1], renderer.pageCount)
			: pageLabel(current, renderer.pageCount);
	return { plan, spread, around, onScreen, stepTo, label };
}

function neighbourSpreads(plan: SpreadPlan, spread: Spread): number[] {
	const before = plan.spreadOf(spread[0] - 1);
	const after = plan.spreadOf(spread[spread.length - 1] + 1);
	return [...after, ...before].filter((page) => !spread.includes(page));
}

/**
 * The book's spreads while double page has room in `box`, else null: single
 * pages at the same place. Pages count as portrait until measured, so a wide
 * page learned late can re-pair the pages after it; the shown page stays.
 */
export function useSpreads(
	renderer: PageRenderer,
	options: SpreadOptions | null,
	direction: Direction,
	box: PageSize | null,
): SpreadPlan | null {
	const windowWidth = typeof window === "undefined" ? 0 : window.innerWidth;
	// A portrait page decides the room, not the page shown, so Double does not come and go page by page.
	const hasRoom =
		options !== null && box !== null && hasRoomForTwo(windowWidth, box, PORTRAIT_ASPECT);
	const wideKey = hasRoom ? widePages(renderer).join(",") : "";
	const coverAlone = options?.coverAlone ?? false;
	const offset = options?.offset ?? false;
	return useMemo(() => {
		if (!hasRoom) return null;
		const wide = new Set(wideKey ? wideKey.split(",").map(Number) : []);
		return spreadPlan(
			planSpreads({
				pageCount: renderer.pageCount,
				coverIndex: renderer.coverIndex,
				coverAlone,
				offset,
				direction,
				isWide: (page) => wide.has(page),
				hints: renderer.spreadHints,
			}),
		);
	}, [hasRoom, wideKey, renderer, coverAlone, offset, direction]);
}

function widePages(renderer: PageRenderer): number[] {
	const wide: number[] = [];
	for (let page = 0; page < renderer.pageCount; page++) {
		const size = renderer.size(page);
		if (renderer.doublePages?.has(page) || (size && isWideSize(size))) wide.push(page);
	}
	return wide;
}
