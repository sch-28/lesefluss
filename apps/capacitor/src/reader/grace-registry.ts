/** Long enough to outlast a route transition's unmount-remount, short enough to free a closed book. */
export const RELEASE_GRACE_MS = 2000;

const waiting = new Set<() => void>();

/** Runs every waiting disposal now: a test file's teardown, before its window goes away. */
export function disposeReleasedNow() {
	for (const dispose of [...waiting]) dispose();
}

interface Entry<T> {
	value: T;
	refs: number;
	cancelDispose?: () => void;
}

/**
 * Values shared by key while anything holds them. The last release disposes
 * one only after a grace period, so the double mount of a route transition
 * gets the same value back.
 */
export function createGraceRegistry<T>(dispose: (value: T) => void) {
	const entries = new Map<string, Entry<T>>();
	return {
		acquire(key: string, create: () => T): { value: T; release: () => void } {
			let entry = entries.get(key);
			if (!entry) {
				entry = { value: create(), refs: 0 };
				entries.set(key, entry);
			}
			entry.cancelDispose?.();
			entry.refs++;
			const held = entry;
			let released = false;
			return {
				value: held.value,
				release: () => {
					if (released) return;
					released = true;
					held.refs--;
					if (held.refs > 0) return;
					const disposeNow = () => {
						cancel();
						if (entries.get(key) === held && entries.delete(key)) dispose(held.value);
					};
					const timer = setTimeout(disposeNow, RELEASE_GRACE_MS);
					const cancel = () => {
						clearTimeout(timer);
						waiting.delete(disposeNow);
					};
					waiting.add(disposeNow);
					held.cancelDispose = cancel;
				},
			};
		},
		peek: (key: string): T | undefined => entries.get(key)?.value,
	};
}
