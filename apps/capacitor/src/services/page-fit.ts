import { useSyncExternalStore } from "react";

/** Whole page in the view, or as wide as the view allows. */
export type PageFit = "page" | "width";

// Per book on this device: a phone and a desktop want different fits, so it never syncs.
const fitKey = (bookId: string) => `lesefluss:page-fit:${bookId}`;

const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
};

export function pageFitOf(bookId: string): PageFit {
	try {
		return localStorage.getItem(fitKey(bookId)) === "width" ? "width" : "page";
	} catch {
		return "page";
	}
}

export function setPageFit(bookId: string, fit: PageFit): void {
	if (pageFitOf(bookId) === fit) return;
	try {
		if (fit === "page") localStorage.removeItem(fitKey(bookId));
		else localStorage.setItem(fitKey(bookId), fit);
	} catch {
		// without storage there is nowhere to keep the pick: the page stays at fit page
	}
	for (const listener of listeners) listener();
}

export function usePageFit(bookId: string): PageFit {
	return useSyncExternalStore(subscribe, () => pageFitOf(bookId));
}
