import { useEffect, useReducer, useState } from "react";
import { releaseOnceDetached } from "./drawn-page";
import type { PageRect } from "./page-content";
import type { DetailWish } from "./page-detail";
import type { DrawnArea, PageRenderer } from "./page-renderer";

export type PageDetail = { element: HTMLElement; area: PageRect };
type Shown = DrawnArea & { wish: string };

/**
 * Draws the parts `wishes` name over their pages, each shown only once drawn, the one it
 * replaces freed after. Null holds what is shown and stops every draw underway: a zoom is
 * still moving, and anything drawn for it now is stale before it lands. A page no longer
 * wished for loses its detail.
 */
export function usePageDetail(renderer: PageRenderer, wishes: readonly DetailWish[] | null) {
	const [, changed] = useReducer((n: number) => n + 1, 0);
	const [shown] = useState(() => new Map<number, Shown>());
	// biome-ignore lint/correctness/useExhaustiveDependencies: a new renderer frees the old one's details
	useEffect(
		() => () => {
			for (const detail of shown.values()) releaseOnceDetached(detail);
			shown.clear();
		},
		[renderer, shown],
	);
	const key = wishes && JSON.stringify(wishes);
	useEffect(() => {
		const drawArea = renderer.drawArea;
		if (key === null || !drawArea) return;
		const wanted = JSON.parse(key) as DetailWish[];
		for (const [index, detail] of shown) {
			if (wanted.some((wish) => wish.index === index)) continue;
			shown.delete(index);
			releaseOnceDetached(detail);
			changed();
		}
		const aborts = new AbortController();
		for (const wish of wanted) {
			const id = JSON.stringify(wish);
			if (shown.get(wish.index)?.wish === id) continue;
			drawArea(wish.index, wish.scale, wish.area, aborts.signal).then(
				(drawn) => {
					if (!drawn) return;
					if (aborts.signal.aborted) return drawn.release();
					const was = shown.get(wish.index);
					shown.set(wish.index, { ...drawn, wish: id });
					if (was) releaseOnceDetached(was);
					changed();
				},
				// The whole page stays under a detail that failed or was stopped.
				() => {},
			);
		}
		return () => aborts.abort();
	}, [renderer, key, shown]);
	return (index: number): PageDetail | null => {
		const detail = shown.get(index);
		return detail ? { element: detail.element, area: detail.area } : null;
	};
}
