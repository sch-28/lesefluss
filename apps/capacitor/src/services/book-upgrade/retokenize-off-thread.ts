import { type RetokenizeMap, retokenizeMap } from "@lesefluss/core";

export type RetokenizeRequest = { content: string };
export type RetokenizeResponse = { result: RetokenizeMap; error?: undefined } | { error: string };

const RETOKENIZE_TIMEOUT_MS = 120_000;

/**
 * `retokenizeMap` on a worker of its own: both counts of a big book take a
 * second or more on a phone, which the book page must not freeze for. In-thread
 * only where workers do not exist.
 */
export async function retokenizeOffThread(content: string): Promise<RetokenizeMap> {
	if (typeof Worker !== "function") return retokenizeMap(content);
	const { default: RetokenizeWorker } = await import("./retokenize.worker?worker");
	const worker = new RetokenizeWorker();
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await new Promise<RetokenizeMap>((resolve, reject) => {
			worker.onmessage = (event: MessageEvent<RetokenizeResponse>) => {
				if (event.data.error === undefined) resolve(event.data.result);
				else reject(new Error(event.data.error));
			};
			worker.onerror = (event) => reject(event.error ?? new Error(event.message));
			timer = setTimeout(() => reject(new Error("re-counting timed out")), RETOKENIZE_TIMEOUT_MS);
			const request: RetokenizeRequest = { content };
			worker.postMessage(request);
		});
	} finally {
		clearTimeout(timer);
		worker.terminate();
	}
}
