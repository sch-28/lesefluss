import { useLayoutEffect, useSyncExternalStore } from "react";

// Headers that are the window's title bar themselves (the new reader's, PageHeader
// isWindowBar): while one is mounted the app's own bar steps aside.
let windowBarHeaders = 0;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
	listeners.add(listener);
	return () => listeners.delete(listener);
};
const notify = () => {
	for (const listener of listeners) listener();
};

export function useWindowBarHeader(isOn: boolean): void {
	useLayoutEffect(() => {
		if (!isOn) return;
		windowBarHeaders += 1;
		notify();
		return () => {
			windowBarHeaders -= 1;
			notify();
		};
	}, [isOn]);
}

export function useHasWindowBarHeader(): boolean {
	return useSyncExternalStore(subscribe, () => windowBarHeaders > 0);
}
