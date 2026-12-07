import type { PageRenderer, PageSize } from "./page-renderer";
import type { StripRange } from "./use-strip-range";

/** Pages either side of those on screen a streamed strip measures, so they land before they scroll in. */
export const STREAMED_MEASURE_RADIUS = 3;

export type Sizes = readonly (PageSize | null)[];

export const sizesOf = (renderer: PageRenderer): Sizes =>
	Array.from({ length: renderer.pageCount }, (_, index) => renderer.size(index));

export const isSameSizes = (was: Sizes, next: Sizes) =>
	was.length === next.length &&
	was.every((size, index) => {
		const other = next[index];
		return size === other || (size?.width === other?.width && size?.height === other?.height);
	});

/**
 * Where measuring starts and how far out it goes: a kept file every page, from the
 * page the strip opened at; a streamed one, whose every measure fetches a page,
 * only the pages near the screen, again as it moves.
 */
export function measureWindow(renderer: PageRenderer, near: StripRange, opened: number) {
	if (!renderer.isStreamed) return { from: opened, radius: renderer.pageCount };
	const onScreen = Math.max(near.middle - near.first, near.last - near.middle);
	return { from: near.middle, radius: onScreen + STREAMED_MEASURE_RADIUS };
}
