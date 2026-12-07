import { tokenizerVersionOf } from "@lesefluss/core";
import { buildPageMap, type PageMap, wordsOf } from "./build";

export type PageMapRequest = { content: string; tokenizerVersion: number; leads: string[] };
export type PageMapResponse = { map: PageMap; error?: undefined } | { error: string };

const BUILD_TIMEOUT_MS = 120_000;

/**
 * `buildPageMap` on a worker of its own, so a long book's word list never
 * freezes the page view. In-thread only where workers do not exist.
 */
export async function buildPageMapOffThread(request: PageMapRequest): Promise<PageMap> {
	if (typeof Worker !== "function") {
		const version = tokenizerVersionOf(request.tokenizerVersion);
		return buildPageMap(wordsOf(request.content, version), request.leads, version);
	}
	const { default: PageMapWorker } = await import("./page-map.worker?worker");
	const worker = new PageMapWorker();
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await new Promise<PageMap>((resolve, reject) => {
			worker.onmessage = (event: MessageEvent<PageMapResponse>) => {
				if (event.data.error === undefined) resolve(event.data.map);
				else reject(new Error(event.data.error));
			};
			worker.onerror = (event) => reject(event.error ?? new Error(event.message));
			timer = setTimeout(() => reject(new Error("page map build timed out")), BUILD_TIMEOUT_MS);
			worker.postMessage(request);
		});
	} finally {
		clearTimeout(timer);
		worker.terminate();
	}
}
