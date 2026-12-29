import { type RefObject, useLayoutEffect, useMemo, useState } from "react";
import { usePageDrawingContext } from "./marks/page-drawing";
import type { PageSize } from "./page-renderer";
import type { ZoomFrame } from "./page-zoom";
import type { PageZoomStore } from "./page-zoom-store";

/** The room kept between a page and the dock, where the page is short enough to leave it. */
const DOCK_GAP_PX = 8;

/** How much of the host's inner box the drawing dock takes, in CSS px: what it lies over and a gap. */
function useDockCover(host: RefObject<HTMLElement | null>, dock: HTMLElement | null) {
	const [cover, setCover] = useState(0);
	useLayoutEffect(() => {
		const el = host.current;
		if (!el || !dock) return setCover(0);
		const read = () => {
			const padding = Number.parseFloat(getComputedStyle(el).paddingBottom) || 0;
			const end = el.getBoundingClientRect().bottom - padding;
			const cover = end - dock.getBoundingClientRect().top;
			setCover(cover > 0 ? cover + DOCK_GAP_PX : 0);
		};
		read();
		const observer = new ResizeObserver(read);
		observer.observe(el);
		observer.observe(dock);
		return () => observer.disconnect();
	}, [host, dock]);
	return cover;
}

/** The page view's zoom frame, handed to `zoom` too; null until its page and box are measured. */
export function useZoomFrame(
	zoom: Pick<PageZoomStore, "setFrame">,
	host: RefObject<HTMLElement | null>,
	base: PageSize | null,
	box: PageSize | null,
): ZoomFrame | null {
	const foot = useDockCover(host, usePageDrawingContext()?.dock ?? null);
	const frame = useMemo(() => (base && box ? { base, box, foot } : null), [base, box, foot]);
	zoom.setFrame(frame);
	return frame;
}
