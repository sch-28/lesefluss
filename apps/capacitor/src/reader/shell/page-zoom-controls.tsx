import { IconButton } from "@lesefluss/ui/icon-button";
import { Minus, Plus } from "lucide-react";
import { ZOOM_MAX, ZOOM_MIN, zoomPercent } from "../pages/page-zoom";
import { type PageZoomStore, usePageZoom } from "../pages/page-zoom-store";

/** − 100% + for a mouse and a trackpad; touch zooms with two fingers. */
export function PageZoomControls({ zoom }: { zoom: PageZoomStore }) {
	const { zoom: at } = usePageZoom(zoom);
	const percent = zoomPercent(at);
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
				className="min-h-11 min-w-12 rounded-full tabular-nums hover:bg-muted"
				aria-label={`Zoom ${percent}, back to fit`}
				title="Back to fit"
				onClick={zoom.reset}
			>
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
