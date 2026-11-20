import { type AlignResult, type AlignText, alignTexts } from "@lesefluss/core";

export type AlignRequest = { a: AlignText; b: AlignText };
export type AlignResponse = { result: AlignResult; error?: undefined } | { error: string };

// The intake runs under the sync lock: a worker that never answers would stall every later sync.
const ALIGN_TIMEOUT_MS = 120_000;

/**
 * `alignTexts` on a worker of its own: a whole book takes seconds on a phone,
 * which on the main thread would freeze the reader and starve its saves.
 * Alignments are rare, so the worker lives for one call. In-thread only where
 * workers do not exist; a worker that fails rejects instead of blocking the UI.
 */
export async function alignOffThread(a: AlignText, b: AlignText): Promise<AlignResult> {
	if (typeof Worker !== "function") return alignTexts(a, b);
	const { default: AlignWorker } = await import("./aligner.worker?worker");
	const worker = new AlignWorker();
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await new Promise<AlignResult>((resolve, reject) => {
			worker.onmessage = (event: MessageEvent<AlignResponse>) => {
				if (event.data.error === undefined) resolve(event.data.result);
				else reject(new Error(event.data.error));
			};
			worker.onerror = (event) => reject(event.error ?? new Error(event.message));
			timer = setTimeout(() => reject(new Error("alignment timed out")), ALIGN_TIMEOUT_MS);
			const request: AlignRequest = { a, b };
			worker.postMessage(request);
		});
	} finally {
		clearTimeout(timer);
		worker.terminate();
	}
}
