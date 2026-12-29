import type { ComponentProps, ReactNode } from "react";
import { pageLabel } from "@/services/page-books";
import type { PageDrawing } from "../pages/marks/page-drawing";
import type { PageRenderer } from "../pages/page-renderer";
import type { DrawTurns } from "./draw-turns";
import type { PageNav } from "./layout-views/pages";
import { PageBar } from "./page-bar";
import { DrawDock } from "./page-drawing-controls";
import { PageThumbnails } from "./page-thumbnails";

type Props = Omit<ComponentProps<typeof PageBar>, "view" | "isHeldOpen" | "overlay"> & {
	view: PageNav | null;
	drawing: PageDrawing;
	/** The turns the drawing dock offers. */
	turns: DrawTurns | null;
	hasText: boolean;
	isWindowWide: boolean;
	/** The search's hit bar, over the page bar. */
	hitBar: ReactNode;
	/** The browse row, which holds the bar open while it sits on it. */
	browseRow: ReactNode;
	pages: PageRenderer | null;
};

/** The bars under a page view: the search's hits and the page bar, or the drawing dock while drawing. */
export function PageBars({ drawing, turns, hasText, isWindowWide, ...rest }: Props) {
	if (drawing.isOn) {
		if (isWindowWide) return null;
		const label = pageLabel(rest.page, rest.pageCount);
		return (
			<DrawDock
				drawing={drawing}
				hasText={hasText}
				turns={turns}
				isRtl={!!rest.isRtl}
				pageLabel={label}
			/>
		);
	}
	const { hitBar, browseRow, pages, view, ...bar } = rest;
	if (!view) return null;
	return (
		<>
			{hitBar}
			<PageBar view={view} {...bar} isHeldOpen={!!browseRow} overlay={browseRow}>
				{pages && <PageThumbnails renderer={pages} page={bar.page} onJump={view.jumpTo} />}
			</PageBar>
		</>
	);
}
