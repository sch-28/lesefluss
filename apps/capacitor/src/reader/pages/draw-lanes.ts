export type Job = { index: number; scale: number | null; abort: AbortController };

/** Draws at once at most, whatever a renderer allows: each holds a decode's memory while it runs. */
export const MAX_PARALLEL_DRAWS = 3;

export const lanesFor = (drawsAtOnce = 1) =>
	Math.min(Math.max(1, Math.floor(drawsAtOnce)), MAX_PARALLEL_DRAWS);

/**
 * The draws running, by page. A draw stopped mid-decode keeps its lane until it
 * ends: an aborted decode cannot be cut short and still holds its share of the device.
 */
export function createDrawLanes() {
	const running = new Map<number, Job>();
	const settling = new Set<Job>();
	const stop = (job: Job) => {
		job.abort.abort();
		if (running.get(job.index) === job) running.delete(job.index);
		if (job.scale !== null) settling.add(job);
	};
	return {
		get busy() {
			return running.size + settling.size;
		},
		has: (index: number) => running.has(index),
		start(index: number): Job {
			const job = { index, scale: null, abort: new AbortController() };
			running.set(index, job);
			return job;
		},
		ended(job: Job) {
			if (running.get(job.index) === job) running.delete(job.index);
			settling.delete(job);
		},
		/**
		 * Stops the draws not in `order` or `isStale`, then those last in line past its
		 * first `front` pages, until `waitingCount` more draws fit in `lanes`.
		 */
		yieldTo(
			order: number[],
			front: number,
			waitingCount: number,
			lanes: number,
			isStale: (job: Job) => boolean,
		) {
			for (const job of running.values()) if (!order.includes(job.index) || isStale(job)) stop(job);
			const behind = [...running.values()]
				.filter((job) => order.indexOf(job.index) >= front)
				.sort((a, b) => order.indexOf(b.index) - order.indexOf(a.index));
			for (const job of behind.slice(0, Math.max(0, running.size + waitingCount - lanes)))
				stop(job);
		},
		close() {
			for (const job of running.values()) job.abort.abort();
			running.clear();
			settling.clear();
		},
	};
}
