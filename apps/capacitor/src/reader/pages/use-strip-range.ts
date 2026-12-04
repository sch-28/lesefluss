import { type RefObject, useCallback, useRef, useState } from "react";
import { placeAt, type StripGeometry } from "./strip-geometry";

type StripPages = { first: number; last: number; middle: number };
/** The first and last page with a pixel on screen, the page in its middle, and which way the strip last moved (1 down). */
export type StripRange = StripPages & { heading: 1 | -1 };

const same = (a: StripRange, b: StripRange) =>
	(Object.keys(a) as (keyof StripRange)[]).every((key) => a[key] === b[key]);

/** The strip's range, read again by `read` after each scroll and layout. */
export function useStripRange(
	host: RefObject<HTMLDivElement | null>,
	laidOut: RefObject<StripGeometry | null>,
	opening: number,
) {
	const [range, setRange] = useState<StripRange>(() => ({
		first: opening,
		last: opening,
		middle: opening,
		heading: 1,
	}));
	const lastTop = useRef<number | null>(null);
	const read = useCallback(() => {
		const el = host.current;
		const shown = laidOut.current;
		if (!el || !shown) return;
		const at = (y: number) => placeAt(shown, y).page;
		const top = el.scrollTop;
		const from = lastTop.current;
		lastTop.current = top;
		setRange((was) => {
			const next: StripRange = {
				first: at(top),
				last: at(top + Math.max(0, el.clientHeight - 1)),
				middle: at(top + el.clientHeight / 2),
				heading: from === null || top === from ? was.heading : top > from ? 1 : -1,
			};
			return same(was, next) ? was : next;
		});
	}, [host, laidOut]);
	return [range, read] as const;
}
