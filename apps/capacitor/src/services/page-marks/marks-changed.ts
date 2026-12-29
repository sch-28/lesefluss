const listeners = new Set<() => void>();

/** Hears of drawings written past the open book's own store: by a sync, a restore or a store left behind. */
export function onMarksChanged(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

export function marksChanged(): void {
	for (const listener of [...listeners]) listener();
}
