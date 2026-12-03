/** Runs at most `max` of the works given at once; the rest wait their turn, in order. */
export function createLimit(max: number) {
	let running = 0;
	const waiting: (() => void)[] = [];
	return <T>(work: () => Promise<T>): Promise<T> =>
		new Promise<T>((resolve, reject) => {
			const run = () => {
				running++;
				work()
					.then(resolve, reject)
					.finally(() => {
						running--;
						waiting.shift()?.();
					});
			};
			if (running < max) run();
			else waiting.push(run);
		});
}
