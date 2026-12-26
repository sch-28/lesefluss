import { useMemo } from "react";
import type { PageRenderer } from "./page-renderer";
import type { ZoomFrame } from "./page-zoom";
import type { PageZoomStore } from "./page-zoom-store";
import { estimatedAspect } from "./strip-estimate";
import { stripGeometry } from "./strip-geometry";
import { useLaidZoom } from "./use-laid-zoom";
import type { StripRange } from "./use-strip-range";
import { useStripSizes } from "./use-strip-sizes";

/** A webtoon this wide reads well on a desktop; wider only blows its pixels up. */
export const STRIP_MAX_WIDTH = 800;
/** Kept each side of a cropped page, whose own paper edge is gone: its text would touch the screen. */
export const CROPPED_GUTTER = 16;

/**
 * The strip's pages laid out at its fit width times `level`, the zoom it lays out at. A page not measured yet
 * stands at `estimatedAspect`; `near` is where the strip is, for a streamed
 * file that measures only the pages there. `gutterPx` stays clear each side.
 */
export function useStripGeometry(
	renderer: PageRenderer,
	near: StripRange,
	box: { width: number; height: number } | null,
	zoom: PageZoomStore,
	gutterPx = 0,
) {
	const laidZoom = useLaidZoom(zoom, { opensAtFit: true });
	const { level } = laidZoom;
	const sizes = useStripSizes(renderer, near);
	const fitWidth = box ? Math.min(box.width - 2 * gutterPx, STRIP_MAX_WIDTH) : 0;
	const width = fitWidth * level;
	const aspect = useMemo(() => estimatedAspect(sizes), [sizes]);
	const geometry = useMemo(() => {
		if (aspect === null || width <= 0) return null;
		const estimate = width * aspect;
		return stripGeometry(
			sizes.map((size) => (size ? (width * size.height) / size.width : estimate)),
		);
	}, [sizes, aspect, width]);
	const frame: ZoomFrame | null =
		box && geometry
			? {
					base: { width: fitWidth, height: Math.max(geometry.total / level, box.height) },
					box: { width: box.width, height: box.height },
				}
			: null;
	return { pageCount: sizes.length, laidZoom, level, fitWidth, width, geometry, frame };
}
