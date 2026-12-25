import { useEffect, useMemo, useReducer } from "react";
import { releaseOnceDetached } from "./drawn-page";
import type { DetailWish } from "./page-detail";
import type { PageRenderer } from "./page-renderer";
import { createTileDrawer, type PageDetail } from "./tile-drawer";

export type { PageDetail } from "./tile-drawer";

const NONE: readonly PageDetail[] = [];

/**
 * Draws the tiles `wishes` name over their pages (see `createTileDrawer`), each shown only
 * once drawn. Null holds what is shown and stops every draw underway.
 */
export function usePageDetail(renderer: PageRenderer, wishes: readonly DetailWish[] | null) {
	const [, changed] = useReducer((n: number) => n + 1, 0);
	const tiles = useMemo(() => {
		const drawArea = renderer.drawArea?.bind(renderer);
		return drawArea ? createTileDrawer(drawArea, changed, { free: releaseOnceDetached }) : null;
	}, [renderer]);
	useEffect(() => () => tiles?.clear(), [tiles]);
	const key = wishes && JSON.stringify(wishes);
	useEffect(() => {
		tiles?.want(key === null ? null : (JSON.parse(key) as DetailWish[]));
	}, [tiles, key]);
	return (index: number): readonly PageDetail[] => tiles?.shown(index) ?? NONE;
}
