import { useSyncExternalStore } from "react";

export type SidebarSectionId = "smart-shelves" | "collections" | "series";

// The sidebar's layout is this device's, like its collapsed state; never synced.
const SHOW_COUNTS_KEY = "sidebar-show-counts";
const COLLAPSED_SECTIONS_KEY = "sidebar-collapsed-sections";

const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
};

function read(key: string): string | null {
	try {
		return localStorage.getItem(key);
	} catch {
		return null;
	}
}

function write(key: string, value: string): void {
	try {
		localStorage.setItem(key, value);
	} catch {
		// Blocked storage keeps the defaults.
	}
	for (const listener of listeners) listener();
}

export const sidebarShowsCounts = () => read(SHOW_COUNTS_KEY) !== "false";

export const setSidebarShowsCounts = (on: boolean) => write(SHOW_COUNTS_KEY, String(on));

/** The stored string itself is the snapshot, so an unchanged list never re-renders. */
const collapsedRaw = () => read(COLLAPSED_SECTIONS_KEY) ?? "[]";

function collapsedOf(raw: string): SidebarSectionId[] {
	try {
		const list: unknown = JSON.parse(raw);
		return Array.isArray(list)
			? list.filter((id): id is SidebarSectionId => typeof id === "string")
			: [];
	} catch {
		return [];
	}
}

export function setSidebarSectionCollapsed(id: SidebarSectionId, collapsed: boolean): void {
	const others = collapsedOf(collapsedRaw()).filter((other) => other !== id);
	write(COLLAPSED_SECTIONS_KEY, JSON.stringify(collapsed ? [...others, id] : others));
}

export function useSidebarShowsCounts(): boolean {
	return useSyncExternalStore(subscribe, sidebarShowsCounts);
}

export function useSidebarSectionCollapsed(id: SidebarSectionId): boolean {
	return collapsedOf(useSyncExternalStore(subscribe, collapsedRaw)).includes(id);
}
