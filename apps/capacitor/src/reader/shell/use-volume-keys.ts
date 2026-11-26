import { useEffect, useRef } from "react";
import { hasOpenOverlay } from "@/commands/guard";
import type { VolumeKeys } from "@/hooks/use-appearance-settings";
import { volumeKeyAction } from "@/pages/reader/use-keyboard-shortcuts";
import { setVolumeKeysEnabled, subscribeVolumeKeys, type VolumeKey } from "@/services/volume-keys";
import type { LayoutView } from "./use-layout-view";
import type { Playback } from "./use-playback";

/**
 * The volume keys as on the classic reader: speed in RSVP, a page in page mode,
 * and here a screen in scroll mode too. Read aloud keeps them for its volume.
 */
export function useVolumeKeys(
	volumeKeys: VolumeKeys,
	view: (Pick<LayoutView, "step"> & { input?: Pick<LayoutView["input"], "selection"> }) | null,
	playback: { rsvp: Playback["rsvp"]; voice: Pick<Playback["voice"], "status"> },
) {
	const isRsvp = !!playback.rsvp;
	const shouldIntercept = volumeKeys.enabled && playback.voice.status === "off";
	const handlerRef = useRef<(key: VolumeKey) => void>(() => {});
	handlerRef.current = (key) => {
		// Native turns the keys off asynchronously, so a press can still land after a sheet opens.
		if (!shouldIntercept || hasOpenOverlay() || view?.input?.selection()) return;
		// Scroll mode moves the way page mode turns, so it takes page mode's direction.
		const action = volumeKeyAction({
			key,
			readerMode: isRsvp ? "rsvp" : "standard",
			paginationStyle: "page",
			invert: volumeKeys.invert,
		});
		if (action === "faster" || action === "slower")
			playback.rsvp?.handle.current?.stepWpm(action === "faster" ? 1 : -1);
		else if (action) view?.step(action === "next" ? 1 : -1);
	};

	useEffect(() => {
		if (!shouldIntercept) return;
		setVolumeKeysEnabled(true);
		return () => setVolumeKeysEnabled(false);
	}, [shouldIntercept]);

	useEffect(() => {
		const subscription = subscribeVolumeKeys((key) => handlerRef.current(key));
		return () => void subscription?.then((handle) => handle?.remove());
	}, []);
}
