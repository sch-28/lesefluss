import { useSyncExternalStore } from "react";

/**
 * A choice kept per book on this device only, in localStorage: what suits a
 * phone's screen does not suit a desktop's, so it never syncs. The fallback is
 * stored as no entry, unless `storeEveryChoice`: a choice whose fallback the
 * caller swaps per read (`of` and `use` take one) keeps every pick, or a pick of
 * today's default would follow the default when it changes.
 */
export function perBookChoice<T extends string>(
	name: string,
	values: readonly T[],
	fallback: T,
	{ storeEveryChoice = false } = {},
) {
	const keyOf = (bookId: string) => `lesefluss:${name}:${bookId}`;
	const listeners = new Set<() => void>();
	const subscribe = (listener: () => void) => {
		listeners.add(listener);
		return () => {
			listeners.delete(listener);
		};
	};
	const of = (bookId: string, orElse: T = fallback): T => {
		try {
			const stored = localStorage.getItem(keyOf(bookId));
			return values.find((value) => value === stored) ?? orElse;
		} catch {
			return orElse;
		}
	};
	const set = (bookId: string, value: T): void => {
		try {
			if (localStorage.getItem(keyOf(bookId)) === value) return;
			if (value === fallback && !storeEveryChoice) localStorage.removeItem(keyOf(bookId));
			else localStorage.setItem(keyOf(bookId), value);
		} catch {
			// without storage there is nowhere to keep the pick: the book keeps the fallback
		}
		for (const listener of listeners) listener();
	};
	const use = (bookId: string, orElse: T = fallback): T =>
		useSyncExternalStore(subscribe, () => of(bookId, orElse));
	return { of, set, use };
}
