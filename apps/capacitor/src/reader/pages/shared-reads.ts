type Shared<T> = { read: Promise<T>; waiters: number; stop: AbortController };

/**
 * Shares one read per page: a caller asking for a page already being read awaits that read.
 * The read keeps its place until every caller waiting on it has dropped it.
 */
export function sharedReads<T>(read: (index: number, signal: AbortSignal) => Promise<T>) {
	const inFlight = new Map<number, Shared<T>>();
	const sharedOf = (index: number) => {
		const stop = new AbortController();
		const shared: Shared<T> = { read: read(index, stop.signal), waiters: 0, stop };
		const drop = () => inFlight.get(index) === shared && inFlight.delete(index);
		shared.read.then(drop, drop);
		inFlight.set(index, shared);
		return shared;
	};
	return (index: number, signal?: AbortSignal): Promise<T> => {
		if (signal?.aborted) return Promise.reject(new DOMException("Aborted", "AbortError"));
		const shared = inFlight.get(index) ?? sharedOf(index);
		shared.waiters++;
		if (!signal) return shared.read;
		return new Promise<T>((resolve, reject) => {
			const leave = () => {
				reject(new DOMException("Aborted", "AbortError"));
				if (--shared.waiters > 0) return;
				if (inFlight.get(index) === shared) inFlight.delete(index);
				shared.stop.abort();
			};
			signal.addEventListener("abort", leave, { once: true });
			shared.read.then(resolve, reject).finally(() => signal.removeEventListener("abort", leave));
		});
	};
}
