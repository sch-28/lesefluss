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
		let isLive = true;
		let frame = 0;
		const renew = () =>
			setSizes((was) => (isSameSizes(was, sizesOf(renderer)) ? was : sizesOf(renderer)));
		const landed = () => {
			if (frame) return;
			frame = requestAnimationFrame(() => {
				frame = 0;
				if (isLive) renew();
			});
		};
		renew();
		(async () => {
			for (const index of nearestFirst(from, renderer.pageCount, radius)) {
				if (!isLive) return;
				if (renderer.size(index)) continue;
				await renderer.measure(index).catch(() => null);
				landed();
			}
		})();
		return () => {
			isLive = false;
			cancelAnimationFrame(frame);
		};
	}, [renderer, from, radius]);
	return sizes;
}
