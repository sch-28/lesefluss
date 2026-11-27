import { useEffect, useState } from "react";
import { nearestFirst } from "./layout/plan";
import type { PageRenderer, PageSize } from "./page-renderer";

const sizesOf = (renderer: PageRenderer) =>
	Array.from({ length: renderer.pageCount }, (_, index) => renderer.size(index));

/**
 * Every page's size, null until measured: `start` is measured first and then
 * outwards, one at a time, and the list is renewed at most once a frame. A page
 * that fails to measure stays null, and its draw says why.
 */
export function useStripSizes(renderer: PageRenderer, start: number) {
	const [sizes, setSizes] = useState<readonly (PageSize | null)[]>(() => sizesOf(renderer));
	// The page the strip opened at: a later one does not restart the measuring.
	const [first] = useState(start);
	useEffect(() => {
		let isLive = true;
		let frame = 0;
		const landed = () => {
			if (frame) return;
			frame = requestAnimationFrame(() => {
				frame = 0;
				if (isLive) setSizes(sizesOf(renderer));
			});
		};
		setSizes(sizesOf(renderer));
		(async () => {
			for (const index of nearestFirst(first, renderer.pageCount, renderer.pageCount)) {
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
	}, [renderer, first]);
	return sizes;
}
