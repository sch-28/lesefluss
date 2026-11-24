/** Listeners that each hear every emit, in the order they were added. */
export function listenerSet<T>() {
	const listeners = new Set<(value: T) => void>();
	return {
		/** Returns the unsubscribe. */
		add(listener: (value: T) => void): () => void {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		emit(value: T) {
			for (const listener of listeners) listener(value);
		},
	};
}
