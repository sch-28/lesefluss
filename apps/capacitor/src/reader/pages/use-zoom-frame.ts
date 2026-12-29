import { type RefObject, useLayoutEffect, useMemo, useState } from "react";
import { usePageDrawingContext } from "./marks/page-drawing";
import type { PageSize } from "./page-renderer";
import type { ZoomFrame } from "./page-zoom";
import type { PageZoomStore } from "./page-zoom-store";

/** How much of the host's inner box the drawing dock lies over, in CSS px. */
function useDockCover(host: RefObject<HTMLElement | null>, dock: HTMLElement | null) {
	const [cover, setCover] = useState(0);
	useLayoutEffect(() => {
		const el = host.current;
		if (!el || !dock) return setCover(0);
		const read = () => {
			const padding = Number.parseFloat(getComputedStyle(el).paddingBottom) || 0;
			const end = el.getBoundingClientRect().bottom - padding;
			setCover(Math.max(0, end - dock.getBoundingClientRect().top));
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
