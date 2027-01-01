import { useSyncExternalStore } from "react";
import { useMediaQuery } from "@/hooks/use-media-query";
import { type AnnotationTab, isAnnotationTab } from "@/pages/reader/annotations-panel";
import { WIDE_MIN_PX } from "../layouts/reader-geometry";

export const PANE_MIN_PX = 340;
export const PANE_MAX_PX = 560;
export const PANE_DEFAULT_PX = 380;
/** The narrowest pane beside text that still gets the wide window's layout. */
const DOCK_QUERY = "(min-width: 960px) and (min-height: 500px)";

// This device's layout, like the sidebar's; never synced.
const KEY = "lesefluss:reader-pane";

type PanePrefs = {
	/** Contents opens beside the text instead of over it. */
	isPinned: boolean;
	isOpen: boolean;
	width: number;
	tab: AnnotationTab | null;
};

export type PaneChange = Partial<PanePrefs>;

const DEFAULTS: PanePrefs = {
	isPinned: false,
	isOpen: false,
	width: PANE_DEFAULT_PX,
	tab: null,
};

/** The pane's width in a window: the text keeps the wide layout's least width. */
export function clampPaneWidth(width: number, windowPx: number): number {
	const max = Math.min(PANE_MAX_PX, windowPx - WIDE_MIN_PX);
	return Math.round(Math.max(PANE_MIN_PX, Math.min(max, width)));
}

function parse(raw: string | null): PanePrefs {
	if (!raw) return DEFAULTS;
	try {
		const stored = JSON.parse(raw) as Partial<PanePrefs> | null;
		return {
			isPinned: stored?.isPinned === true,
			isOpen: stored?.isOpen === true,
			width: Number.isFinite(stored?.width) ? Number(stored?.width) : PANE_DEFAULT_PX,
			tab: isAnnotationTab(stored?.tab) ? stored.tab : null,
		};
	} catch {
		return DEFAULTS;
	}
}

const listeners = new Set<() => void>();
let held: { raw: string | null; prefs: PanePrefs } = { raw: null, prefs: DEFAULTS };

function read(): PanePrefs {
	let raw: string | null = null;
	try {
		raw = localStorage.getItem(KEY);
	} catch {
		return held.prefs;
	}
	if (raw !== held.raw) held = { raw, prefs: parse(raw) };
	return held.prefs;
}

export function setPanePrefs(change: PaneChange): void {
	const prefs = { ...read(), ...change };
	const raw = JSON.stringify(prefs);
	try {
		localStorage.setItem(KEY, raw);
		held = { raw, prefs };
	} catch {
		// Blocked storage keeps the choice until the app closes.
		held = { raw: held.raw, prefs };
	}
	for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
	listeners.add(listener);
	window.addEventListener("resize", listener);
	return () => {
		listeners.delete(listener);
		window.removeEventListener("resize", listener);
	};
}

export type ReaderPaneState = {
	canDock: boolean;
	/** Contents opens as the pane, whether or not it is open now. */
	isDocked: boolean;
	isOpen: boolean;
	/** The room it takes beside the text; 0 while it is not shown. */
	roomPx: number;
	widthPx: number;
	tab: AnnotationTab | null;
};

export function useReaderPane(): ReaderPaneState {
	const prefs = useSyncExternalStore(subscribe, read);
	const windowPx = useSyncExternalStore(subscribe, () => window.innerWidth);
	const canDock = useMediaQuery(DOCK_QUERY);
	const isDocked = canDock && prefs.isPinned;
	const isOpen = isDocked && prefs.isOpen;
	const widthPx = clampPaneWidth(prefs.width, windowPx);
	return { canDock, isDocked, isOpen, roomPx: isOpen ? widthPx : 0, widthPx, tab: prefs.tab };
}
