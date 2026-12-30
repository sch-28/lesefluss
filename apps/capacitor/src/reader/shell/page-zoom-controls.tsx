import { IconButton } from "@lesefluss/ui/icon-button";
import { Minus, Plus, Shrink } from "lucide-react";
import { ZOOM_FIT, ZOOM_MAX, ZOOM_MIN, zoomPercent } from "../pages/page-zoom";
import { type PageZoomStore, usePageZoomLevel } from "../pages/page-zoom-store";

/** − 100% + for a mouse and a trackpad; touch zooms with two fingers. */
export function PageZoomControls({ zoom }: { zoom: PageZoomStore }) {
	const at = usePageZoomLevel(zoom);
	const percent = zoomPercent(at);
	const isFit = at === ZOOM_FIT;
	return (
		<span className="pointer-fine:flex hidden items-center" data-testid="page-zoom-controls">
			<IconButton
				aria-label="Zoom out"
				title="Zoom out"
				disabled={at <= ZOOM_MIN}
				onClick={() => zoom.step(-1)}
			>
				<Minus className="size-4" />
			</IconButton>
			<button
				type="button"
				className="flex min-h-11 min-w-12 items-center justify-center gap-1 rounded-full px-2 tabular-nums hover:bg-muted aria-disabled:hover:bg-transparent"
				aria-label={isFit ? `Zoom ${percent}, at fit` : `Zoom ${percent}, back to fit`}
				title={isFit ? undefined : "Back to fit"}
				aria-disabled={isFit}
				onClick={zoom.reset}
			>
				{!isFit && <Shrink aria-hidden className="size-3.5" />}
				{percent}
			</button>
			<IconButton
				aria-label="Zoom in"
				title="Zoom in"
				disabled={at >= ZOOM_MAX}
				onClick={() => zoom.step(1)}
			>
				<Plus className="size-4" />
			</IconButton>
		</span>
	);
}
