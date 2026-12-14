import type { VolumeKeys } from "@/hooks/use-appearance-settings";
import type { Direction } from "../pages/page-zoom";
import type { PageZoomStore } from "../pages/page-zoom-store";
import type { PageNav } from "./layout-views/pages";
import { usePageTurnKeys } from "./use-page-turn-keys";
import { useVolumeKeys } from "./use-volume-keys";

const NO_PLAYBACK = { rsvp: null, voice: { status: "off" as const } };

/** The page reader's key and volume-key turns; while drawing none, so the saved place stays where drawing began. */
export function usePageTurns(
	view: PageNav | null,
	isDrawing: boolean,
	volumeKeys: VolumeKeys,
	pageCount: number,
	direction: Direction,
	zoom: PageZoomStore | null,
) {
	const turnable = isDrawing ? null : view;
	useVolumeKeys(volumeKeys, turnable, NO_PLAYBACK);
	usePageTurnKeys(turnable, pageCount, direction, zoom);
}
