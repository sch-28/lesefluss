/** Listeners of one controller event; `on` returns the stop. */
export function createChannel<A extends unknown[]>() {
	const listeners = new Set<(...args: A) => void>();
	return {
		on(listener: (...args: A) => void) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		emit(...args: A) {
			for (const listener of listeners) listener(...args);
		},
		clear: () => listeners.clear(),
	};
}
