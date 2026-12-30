import { useEffect, useSyncExternalStore } from "react";
import { isTypingTarget } from "@/commands/guard";
import {
	clampZoom,
	FIT_ZOOM,
	type PageZoom,
	stepZoom,
	ZOOM_FIT,
	type ZoomFrame,
	zoomAt,
} from "./page-zoom";

/**
 * One page view's zoom, shared by the page (gestures), the bottom bar and the keys. Never a
 * position: nothing here reaches the controller. `opening` is the level a page view opens at,
 * and `keep` stores a level the page view settles on for the book's next opening.
 */
export function createPageZoom(openingLevel: number = ZOOM_FIT, keep?: (level: number) => void) {
	let opening = clampZoom(openingLevel);
	let state: PageZoom = { ...FIT_ZOOM, zoom: opening };
	let frame: ZoomFrame | null = null;
	const listeners = new Set<() => void>();
	const set = (next: PageZoom) => {
		if (
			next.zoom === state.zoom &&
			next.centre.x === state.centre.x &&
			next.centre.y === state.centre.y
		)
			return;
		state = next;
		for (const listener of listeners) listener();
	};
	const zoomTo = (zoom: number, focal?: { x: number; y: number }) =>
		set(frame ? zoomAt(state, frame, zoom, focal) : { ...state, zoom: clampZoom(zoom) });
	return {
		get: () => state,
		frame: () => frame,
		opening: () => opening,
		subscribe(listener: () => void) {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		/** The page reports its frame as it lays out, so the bar's and the keys' zoom keep the view's centre. */
		setFrame(next: ZoomFrame | null) {
			frame = next;
		},
		set,
		zoomTo,
		remember(level: number) {
			opening = level;
		},
		keep,
		step: (by: 1 | -1) => zoomTo(stepZoom(state.zoom, by)),
		reset: () => zoomTo(ZOOM_FIT),
	};
}

export type PageZoomStore = ReturnType<typeof createPageZoom>;

export function usePageZoom(store: PageZoomStore): PageZoom {
	return useSyncExternalStore(store.subscribe, store.get);
}

/** The zoom alone: a pan, or the strip's scroll kept in the store, renders nothing. */
export const usePageZoomLevel = (store: PageZoomStore): number =>
	useSyncExternalStore(store.subscribe, () => store.get().zoom);

export type ZoomKey = "in" | "out" | "reset";

/** Ctrl or Cmd with +, − or 0, the browser's own zoom keys; null for anything else. */
export function pageZoomKey(event: KeyboardEvent): ZoomKey | null {
	if (!(event.ctrlKey || event.metaKey) || event.altKey) return null;
	const target = event.target instanceof Element ? event.target : null;
	if (isTypingTarget(target)) return null;
	if (event.key === "+" || event.key === "=") return "in";
	if (event.key === "-" || event.key === "_") return "out";
	return event.key === "0" ? "reset" : null;
}

/** The zoom keys zoom the page instead of the whole app while a page view is open. */
export function useZoomKeys(store: PageZoomStore | null) {
	useEffect(() => {
		if (!store) return;
		const down = (event: KeyboardEvent) => {
			const key = pageZoomKey(event);
			if (!key) return;
			event.preventDefault();
			if (key === "reset") store.reset();
			else store.step(key === "in" ? 1 : -1);
		};
		window.addEventListener("keydown", down);
		return () => window.removeEventListener("keydown", down);
	}, [store]);
}
