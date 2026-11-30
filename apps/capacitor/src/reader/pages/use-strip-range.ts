import { type RefObject, useCallback, useState } from "react";
import { KEEP_RADIUS } from "./render-scheduler";
import { placeAt, type StripGeometry } from "./strip-geometry";

/** The first and last page with a pixel on screen, and the page in its middle. */
export type StripRange = { first: number; last: number; middle: number };

/**
 * Zoomed, where each page may be drawn up to the area cap, only the pages on screen and one
 * more either side stay drawn.
 */
export const keepAround = (range: StripRange) =>
	Math.max(range.middle - range.first, range.last - range.middle) + KEEP_RADIUS;

/** The strip's range, read again by `read` after each scroll and layout. */
export function useStripRange(
	host: RefObject<HTMLDivElement | null>,
	laidOut: RefObject<StripGeometry | null>,
	opening: number,
) {
	const [range, setRange] = useState<StripRange>({
		first: opening,
		last: opening,
		middle: opening,
	});
	const read = useCallback(() => {
		const el = host.current;
		const shown = laidOut.current;
		if (!el || !shown) return;
		const at = (y: number) => placeAt(shown, y).page;
		const next = {
			first: at(el.scrollTop),
			last: at(el.scrollTop + Math.max(0, el.clientHeight - 1)),
			middle: at(el.scrollTop + el.clientHeight / 2),
		};
		setRange((was) =>
			was.first === next.first && was.last === next.last && was.middle === next.middle ? was : next,
		);
	}, [host, laidOut]);
	return [range, read] as const;
}
