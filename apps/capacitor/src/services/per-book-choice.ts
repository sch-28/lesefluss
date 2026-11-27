import { useSyncExternalStore } from "react";

/**
 * A choice kept per book on this device only, in localStorage: what suits a
 * phone's screen does not suit a desktop's, so it never syncs. The fallback is
 * stored as no entry.
 */
export function perBookChoice<T extends string>(name: string, values: readonly T[], fallback: T) {
	const keyOf = (bookId: string) => `lesefluss:${name}:${bookId}`;
	const listeners = new Set<() => void>();
	const subscribe = (listener: () => void) => {
		listeners.add(listener);
		return () => {
			listeners.delete(listener);
		};
	};
	const of = (bookId: string): T => {
		try {
			const stored = localStorage.getItem(keyOf(bookId));
			return values.find((value) => value === stored) ?? fallback;
		} catch {
			return fallback;
		}
	};
	const set = (bookId: string, value: T): void => {
		if (of(bookId) === value) return;
		try {
			if (value === fallback) localStorage.removeItem(keyOf(bookId));
			else localStorage.setItem(keyOf(bookId), value);
		} catch {
			// without storage there is nowhere to keep the pick: the book keeps the fallback
		}
		for (const listener of listeners) listener();
	};
	const use = (bookId: string): T => useSyncExternalStore(subscribe, () => of(bookId));
	return { of, set, use };
}
