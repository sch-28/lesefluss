import { useMemo } from "react";
import type { PageRenderer } from "./page-renderer";
import type { ZoomFrame } from "./page-zoom";
import type { PageZoomStore } from "./page-zoom-store";
import { stripGeometry } from "./strip-geometry";
import type { StripRange } from "./use-strip-range";
import { useStripSizes } from "./use-strip-sizes";
import { useStripZoomLevel } from "./use-strip-zoom";

/** A webtoon this wide reads well on a desktop; wider only blows its pixels up. */
export const STRIP_MAX_WIDTH = 800;

/**
 * The strip's pages laid out at its fit width times the zoom. A page not measured yet
 * stands at the opening page's shape; `near` is where the strip is, for a streamed
 * file that measures only the pages there.
 */
export function useStripGeometry(
	renderer: PageRenderer,
	opening: number,
	near: StripRange,
	box: { width: number; height: number } | null,
	zoom: PageZoomStore,
) {
	const sizes = useStripSizes(renderer, near);
	const level = useStripZoomLevel(zoom);
	const fitWidth = box ? Math.min(box.width, STRIP_MAX_WIDTH) : 0;
	const width = fitWidth * level;
	const shape = sizes[opening] ?? sizes.find((size) => size !== null) ?? null;
	const geometry = useMemo(() => {
		if (!shape || width <= 0) return null;
		const estimate = (width * shape.height) / shape.width;
		return stripGeometry(
			sizes.map((size) => (size ? (width * size.height) / size.width : estimate)),
		);
	}, [sizes, shape, width]);
	const frame: ZoomFrame | null =
		box && geometry
			? {
					base: { width: fitWidth, height: Math.max(geometry.total / level, box.height) },
					box: { width: box.width, height: box.height },
				}
			: null;
	return { pageCount: sizes.length, level, fitWidth, width, geometry, frame };
}
