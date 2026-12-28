import { useEffect, useSyncExternalStore } from "react";

/**
 * Long downloads keyed by what they download, held outside the page that started
 * them: leaving the page neither stops one nor loses its progress, and a page
 * that comes back shows it again. `isWatched` says whether a page shows a key now,
 * so a run that ends unseen can say so another way.
 */
export function createRunStore<S>(idle: S) {
	const states = new Map<string, S>();
	const controllers = new Map<string, AbortController>();
	const watchers = new Map<string, number>();
	const listeners = new Set<() => void>();
	const notify = () => {
		for (const listener of listeners) listener();
	};
	const subscribe = (listener: () => void) => {
		listeners.add(listener);
		return () => void listeners.delete(listener);
	};
	const get = (key: string): S => states.get(key) ?? idle;

	return {
		get,
		subscribe,
		set(key: string, state: S) {
			states.set(key, state);
			notify();
		},
		/** A new controller for the key's run; the run in flight, if any, is the caller's to check first. */
		begin(key: string): AbortController {
			const controller = new AbortController();
			controllers.set(key, controller);
			return controller;
		},
		abort(key: string) {
			controllers.get(key)?.abort();
		},
		isWatched: (key: string) => (watchers.get(key) ?? 0) > 0,
		/** The key's state, and the key counts as watched while the calling component is mounted. */
		useRun(key: string): S {
			useEffect(() => {
				watchers.set(key, (watchers.get(key) ?? 0) + 1);
				return () => {
					watchers.set(key, (watchers.get(key) ?? 1) - 1);
				};
			}, [key]);
			return useSyncExternalStore(
				subscribe,
				() => get(key),
				() => get(key),
			);
		},
		/** Forgets every run; for tests. */
		reset() {
			for (const controller of controllers.values()) controller.abort();
			states.clear();
			controllers.clear();
			notify();
		},
	};
}
