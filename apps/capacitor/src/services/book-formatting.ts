import { useSyncExternalStore } from "react";

export type BookFormatting = "full" | "reduced" | "off";

/**
 * Device-local like the labs reader it belongs to: it touches only that
 * reader, so a synced column would be a migration for a setting still in labs.
 */
const KEY = "lesefluss:book-formatting";
const VALUES: readonly BookFormatting[] = ["full", "reduced", "off"];
const listeners = new Set<() => void>();

export function getBookFormatting(): BookFormatting {
	try {
		const stored = localStorage.getItem(KEY);
		return VALUES.find((v) => v === stored) ?? "full";
	} catch {
		return "full";
	}
}

export function setBookFormatting(value: BookFormatting): void {
	try {
		if (value === "full") localStorage.removeItem(KEY);
		else localStorage.setItem(KEY, value);
	} catch {
		// best-effort: without storage the book keeps its full formatting
	}
	for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

export function useBookFormatting(): BookFormatting {
	return useSyncExternalStore(subscribe, getBookFormatting);
}
