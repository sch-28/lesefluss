import { useEffect, useState } from "react";
import { nearestFirst } from "./layout/plan";
import type { PageRenderer } from "./page-renderer";
import { isSameSizes, measureWindow, type Sizes, sizesOf } from "./strip-measure";
import type { StripRange } from "./use-strip-range";

/**
 * Each page's size, null until measured: from `measureWindow`'s start outwards as far
 * as its radius, one at a time, and the list is renewed at most once a frame. A
 * page that fails to measure stays null, and its draw says why.
 */
export function useStripSizes(renderer: PageRenderer, near: StripRange) {
	const [sizes, setSizes] = useState<Sizes>(() => sizesOf(renderer));
	// The page the strip opened at: for a kept file a later one does not restart the measuring.
	const [opened] = useState(near.middle);
	const { from, radius } = measureWindow(renderer, near, opened);
	useEffect(() => {
		let frame = 0;
		const movedOn = new AbortController();
		const renew = () =>
			setSizes((was) => (isSameSizes(was, sizesOf(renderer)) ? was : sizesOf(renderer)));
		const landed = () => {
			if (frame) return;
			frame = requestAnimationFrame(() => {
				frame = 0;
				if (!movedOn.signal.aborted) renew();
			});
		};
		renew();
		(async () => {
			for (const index of nearestFirst(from, renderer.pageCount, radius)) {
				if (movedOn.signal.aborted) return;
				if (renderer.size(index)) continue;
				await renderer.measure(index, movedOn.signal).catch(() => null);
				landed();
			}
		})();
		return () => {
			movedOn.abort();
			cancelAnimationFrame(frame);
		};
	}, [renderer, from, radius]);
	return sizes;
}
