import { useLayoutEffect } from "react";
import { clampZoom, ZOOM_FIT } from "./page-zoom";
import type { PageZoomStore } from "./page-zoom-store";

/** The page view's last zoom level, per book on this device only: it suits one screen, so it never syncs. */
const keyOf = (bookId: string) => `lesefluss:page-zoom:${bookId}`;

export function pageZoomLevelOf(bookId: string): number {
	try {
		const stored = localStorage.getItem(keyOf(bookId))?.trim();
		return stored ? clampZoom(Number(stored)) : ZOOM_FIT;
	} catch {
		return ZOOM_FIT;
	}
}

export function setPageZoomLevel(bookId: string, level: number): void {
	try {
		if (level === ZOOM_FIT) localStorage.removeItem(keyOf(bookId));
		else localStorage.setItem(keyOf(bookId), String(level));
	} catch {
		// without storage the book opens at fit
	}
}

/**
 * The page view keeps the levels it shows while it is mounted. A layout effect: the strip
 * resets the store to fit as it mounts and unmounts, which must land while nothing here listens.
 */
export function useRememberedZoom(store: PageZoomStore) {
	useLayoutEffect(() => {
		let level = store.get().zoom;
		let pending: ReturnType<typeof setTimeout> | undefined;
		const save = () => {
			pending = undefined;
			store.keep?.(level);
		};
		const unsubscribe = store.subscribe(() => {
			const next = store.get().zoom;
			if (next === level) return;
			level = next;
			store.remember(next);
			clearTimeout(pending);
			pending = setTimeout(save, SAVE_DELAY_MS);
		});
		return () => {
			unsubscribe();
			if (pending) {
				clearTimeout(pending);
				save();
			}
		};
	}, [store]);
}

const SAVE_DELAY_MS = 300;
