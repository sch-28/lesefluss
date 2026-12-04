import { log } from "../../utils/log";

export type DecodeRequest = { id: number; blob: Blob; options?: ImageBitmapOptions };
export type DecodeResponse = { id: number; bitmap?: ImageBitmap; error?: string };
type Asked = {
	blob: Blob;
	options?: ImageBitmapOptions;
	resolve: (bitmap: ImageBitmap) => void;
	reject: (error: Error) => void;
};

let worker: Promise<Worker> | null = null;
let isBroken = false;
let nextId = 0;
const waiting = new Map<number, Asked>();

const onMainThread = (asked: Asked) =>
	createImageBitmap(asked.blob, asked.options).then(asked.resolve, asked.reject);

function breakDown(reason: unknown) {
	log.warn("pages", "decode worker failed; decoding pages on the main thread:", reason);
	isBroken = true;
	void worker?.then((broken) => broken.terminate());
	worker = null;
	for (const asked of waiting.values()) onMainThread(asked);
	waiting.clear();
}

async function createWorker(): Promise<Worker> {
	const { default: DecodeWorker } = await import("./decode-bitmap.worker?worker");
	const created = new DecodeWorker();
	created.onmessage = ({ data }: MessageEvent<DecodeResponse>) => {
		const asked = waiting.get(data.id);
		waiting.delete(data.id);
		if (!data.bitmap) asked?.reject(new Error(data.error ?? "COMIC_PAGE_DECODE"));
		else if (asked) asked.resolve(data.bitmap);
		else data.bitmap.close();
	};
	created.onerror = (event) => breakDown(event.error ?? event.message);
	return created;
}

/**
 * A page's bitmap decoded and resized in a worker: Chrome resizes a blob's bitmap on the
 * thread that asked for it, and on the main thread a large page's sharper redraw stalls
 * a frame for 75 ms at 6x CPU (LESE-344). Without workers it decodes here.
 */
export function decodeBitmap(blob: Blob, options?: ImageBitmapOptions): Promise<ImageBitmap> {
	return new Promise((resolve, reject) => {
		const asked = { blob, options, resolve, reject };
		if (isBroken || typeof Worker !== "function") return void onMainThread(asked);
		worker ??= createWorker();
		const id = nextId++;
		waiting.set(id, asked);
		worker.then(
			(on) => on.postMessage({ id, blob, options } satisfies DecodeRequest),
			(reason) => {
				if (waiting.has(id)) breakDown(reason);
			},
		);
	});
}
