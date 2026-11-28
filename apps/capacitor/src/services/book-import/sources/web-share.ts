import { copyFile } from "../../originals/stream";
import type { PickedFile } from "./file-picker";
import { readWebFile } from "./read-file";

/** Where the service worker keeps files shared to the installed web app (sw.js). */
const SHARE_CACHE = "lesefluss-share";
/** As many as the service worker keeps from one share. */
export const MAX_SHARED_FILES = 20;

interface LaunchParams {
	files: readonly { kind: string; getFile(): Promise<File> }[];
}
type LaunchQueue = { setConsumer(consumer: (params: LaunchParams) => void): void };

export function pickedFromWebFile(file: File): PickedFile {
	return {
		name: file.name,
		mimeType: file.type || undefined,
		size: file.size,
		readWhole: () => readWebFile(file),
		copyInto: (backend, options) => copyFile(file, backend, options),
	};
}

/** Files shared to the app, taken once: the cache is emptied as they are read. */
export async function takeSharedWebFiles(): Promise<File[]> {
	if (typeof caches === "undefined" || !(await caches.has(SHARE_CACHE))) return [];
	const cache = await caches.open(SHARE_CACHE);
	const files: File[] = [];
	for (const request of await cache.keys()) {
		const response = await cache.match(request);
		if (!response) continue;
		const name = decodeURIComponent(response.headers.get("x-file-name") ?? "");
		const type = decodeURIComponent(response.headers.get("x-file-type") ?? "");
		if (name) files.push(new File([await response.blob()], name, { type }));
	}
	await caches.delete(SHARE_CACHE);
	return files;
}

/** Files opened with the installed web app ("Open with"), through the manifest's file handlers. */
export function subscribeLaunchedWebFiles(onFiles: (files: File[]) => void): void {
	const queue = (window as { launchQueue?: LaunchQueue }).launchQueue;
	queue?.setConsumer(async ({ files }) => {
		const opened = await Promise.all(
			files
				.filter((handle) => handle.kind === "file")
				.slice(0, MAX_SHARED_FILES)
				.map((handle) => handle.getFile()),
		);
		if (opened.length > 0) onFiles(opened);
	});
}
