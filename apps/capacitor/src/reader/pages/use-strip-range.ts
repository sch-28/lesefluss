import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { placeAt, type StripGeometry } from "./strip-geometry";
import { createStripMotion } from "./strip-motion";

type StripPages = { first: number; last: number; middle: number };
/** The first and last page with a pixel on screen, the page in its middle, and how the strip moves. */
export type StripRange = StripPages & { heading: 1 | -1; isMoving: boolean };

const same = (a: StripRange, b: StripRange) =>
	(Object.keys(a) as (keyof StripRange)[]).every((key) => a[key] === b[key]);

/** The strip's range, read again by `read` after each scroll and layout, and once it stops. */
export function useStripRange(
	host: RefObject<HTMLDivElement | null>,
	laidOut: RefObject<StripGeometry | null>,
	opening: number,
) {
	const [range, setRange] = useState<StripRange>(() => {
		const at = { first: opening, last: opening, middle: opening };
		return { ...at, heading: 1, isMoving: false };
	});
	const reread = useRef(() => {});
	const [motion] = useState(() => createStripMotion(() => reread.current()));
	const read = useCallback(() => {
		const el = host.current;
		const shown = laidOut.current;
		if (!el || !shown) return;
		const at = (y: number) => placeAt(shown, y).page;
		const top = el.scrollTop;
		const next: StripRange = {
			first: at(top),
			last: at(top + Math.max(0, el.clientHeight - 1)),
			middle: at(top + el.clientHeight / 2),
			...motion.read(top, performance.now()),
		};
		setRange((was) => (same(was, next) ? was : next));
	}, [host, laidOut, motion]);
	reread.current = read;
	useEffect(() => motion.stop, [motion]);
	return [range, read] as const;
}
