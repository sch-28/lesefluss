/** Long enough to outlast a route transition's unmount-remount, short enough to free a closed book. */
export const RELEASE_GRACE_MS = 2000;

interface Entry<T> {
	value: T;
	refs: number;
	timer?: ReturnType<typeof setTimeout>;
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
			clearTimeout(entry.timer);
			entry.timer = undefined;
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
					held.timer = setTimeout(() => {
						if (held.refs > 0 || entries.get(key) !== held) return;
						entries.delete(key);
						dispose(held.value);
					}, RELEASE_GRACE_MS);
				},
			};
		},
		peek: (key: string): T | undefined => entries.get(key)?.value,
	};
}
