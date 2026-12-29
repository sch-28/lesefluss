import type { VolumeKeys } from "@/hooks/use-appearance-settings";
import type { PageDrawing } from "../pages/marks/page-drawing";
import type { Direction } from "../pages/page-zoom";
import type { PageZoomStore } from "../pages/page-zoom-store";
import { type DrawTurns, drawTurns } from "./draw-turns";
import type { PageNav } from "./layout-views/pages";
import { usePageTurnKeys } from "./use-page-turn-keys";
import { useVolumeKeys } from "./use-volume-keys";

const NO_PLAYBACK = { rsvp: null, voice: { status: "off" as const } };

/**
 * The page reader's key and volume-key turns, and the turns its drawing tools offer. While drawing
 * Space moves the page instead of turning it, and in Scroll no key moves the pages.
 */
export function usePageTurns(
	view: PageNav | null,
	drawing: Pick<PageDrawing, "isOn" | "marks">,
	volumeKeys: VolumeKeys,
	pages: { shown: readonly number[]; count: number; isScroll: boolean },
	direction: Direction,
	zoom: PageZoomStore | null,
): DrawTurns | null {
	const turns =
		view && drawing.isOn && !pages.isScroll
			? drawTurns(view, drawing.marks, pages.shown, pages.count)
			: null;
	const turnable = drawing.isOn ? turns : view;
	useVolumeKeys(volumeKeys, turnable, NO_PLAYBACK);
	usePageTurnKeys(turnable, pages.count, direction, zoom, !drawing.isOn);
	return turns;
}
