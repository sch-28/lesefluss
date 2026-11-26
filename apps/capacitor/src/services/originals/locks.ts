import { nameOfPath } from "./paths";

/**
 * Saves writing or about to record each name, counted, so a sweep and a
 * release never take a file between its write and the row that references it.
 * Shared by every content-addressed store; their names never collide.
 */
const holds = new Map<string, number>();

export function hold(name: string): () => void {
	holds.set(name, (holds.get(name) ?? 0) + 1);
	let released = false;
	return () => {
		if (released) return;
		released = true;
		const left = (holds.get(name) ?? 1) - 1;
		if (left > 0) holds.set(name, left);
		else holds.delete(name);
	};
}

/** Keeps an open book's original from the sweep until the returned release. */
export function holdOriginal(filePath: string): () => void {
	const name = nameOfPath(filePath);
	return name ? hold(name) : () => {};
}

export function isHeld(name: string): boolean {
	return holds.has(name);
}

/** One write or removal per name at a time, so two saves of one file never interleave. */
const queues = new Map<string, Promise<unknown>>();

export function serialized<T>(name: string, task: () => Promise<T>): Promise<T> {
	const run = (queues.get(name) ?? Promise.resolve()).then(task, task);
	const tail = run.catch(() => {});
	queues.set(name, tail);
	void tail.then(() => {
		if (queues.get(name) === tail) queues.delete(name);
	});
	return run;
}
