/** Runs at most `max` works at once, the rest in order; one whose `signal` aborts while it waits rejects unrun. */
export function createLimit(max: number) {
	let running = 0;
	const waiting: (() => void)[] = [];
	return <T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> =>
		new Promise<T>((resolve, reject) => {
			const run = () => {
				running++;
				const aborted =
					signal?.aborted && Promise.reject(new DOMException("Aborted", "AbortError"));
				(aborted || Promise.resolve().then(work)).then(resolve, reject).finally(() => {
					running--;
					waiting.shift()?.();
				});
			};
			if (running < max) run();
			else waiting.push(run);
		});
}
