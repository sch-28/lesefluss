import { Capacitor, registerPlugin } from "@capacitor/core";
import { COMIC_MAX_INFLATED_BYTES } from "@lesefluss/book-import/comic/archive";
import { ZIP_LIMITS } from "@lesefluss/book-import/comic/zip";
import { PAGE_FILE_CAPS } from "@lesefluss/core";
import { originalsDirectory } from "../db/driver/web/opfs-layout";
import { getDesktopBridge } from "../desktop";
import type { CopyRequest, CopyResponse } from "./copy.worker";
import { createSha256, ORIGINALS_DIR, type OriginalsBackend, partName } from "./paths";

/** A file copied into the store under a part name and hashed on the way; `commit` names it. */
export type StreamedPart = {
	sha256: string;
	size: number;
	commit(name: string): Promise<void>;
	discard(): Promise<void>;
};

export type CopyOptions = { signal?: AbortSignal; onBytes?: (copied: number) => void };

const cancelled = () => new Error("CANCELLED");

/** No import takes more; a provider that understated the size stops here, not when the device is full. */
export const COPY_MAX_BYTES = Math.max(...Object.values(PAGE_FILE_CAPS));

type OriginalImportPlugin = {
	copy(options: {
		from: string;
		to: string;
		id: string;
		maxBytes: number;
	}): Promise<{ sha256: string; size: number }>;
	convertCbr(options: {
		from: string;
		to: string;
		id: string;
		maxBytes: number;
		limits: { entries: number; entryBytes: number; totalBytes: number; ratio: number };
	}): Promise<{ sha256: string; sourceSha256: string; size: number }>;
	cancel(options: { id: string }): Promise<void>;
	freeBytes(): Promise<{ bytes: number }>;
	addListener(
		event: "progress",
		cb: (data: { id: string; bytes: number }) => void,
	): Promise<{ remove(): Promise<void> }>;
};

const OriginalImport = registerPlugin<OriginalImportPlugin>("OriginalImport");

/** Android: a picked `content://` URI copied natively; its bytes never cross the bridge. */
export function copyNative(
	from: string,
	backend: OriginalsBackend,
	options: CopyOptions = {},
): Promise<StreamedPart> {
	return runNative(
		(to, id) => OriginalImport.copy({ from, to, id, maxBytes: COPY_MAX_BYTES }),
		backend,
		options,
		["CANCELLED", "STORAGE_FULL", "FILE_TOO_LARGE"],
	);
}

/** A converted CBR: the stored part is a CBZ, `sourceSha256` the picked .cbr's hash. */
export type ConvertedPart = StreamedPart & { sourceSha256: string };

/** What a CBR's conversion may refuse with; anything else reads as a failed read. */
const CBR_CODES = [
	"CANCELLED",
	"STORAGE_FULL",
	"IMPORT_TOO_LARGE",
	"COMIC_TOO_LARGE",
	"COMIC_ENCRYPTED",
	"COMIC_DAMAGED",
	"COMIC_UNSUPPORTED",
	"COMIC_NO_PAGES",
	"CBR_MULTIVOLUME",
];

/**
 * Android: a picked RAR comic converted natively (libarchive) into a stored
 * CBZ under the same limits the CBZ reader applies, so the CBZ import reads it
 * as any other. The .cbr itself is not kept.
 */
export function convertCbrNative(
	from: string,
	backend: OriginalsBackend,
	options: CopyOptions = {},
): Promise<ConvertedPart> {
	return runNative(
		(to, id) =>
			OriginalImport.convertCbr({
				from,
				to,
				id,
				maxBytes: PAGE_FILE_CAPS.cbz,
				limits: {
					entries: ZIP_LIMITS.entries,
					entryBytes: ZIP_LIMITS.entryBytes,
					totalBytes: Math.min(COMIC_MAX_INFLATED_BYTES, PAGE_FILE_CAPS.cbz),
					ratio: ZIP_LIMITS.ratio,
				},
			}),
		backend,
		options,
		CBR_CODES,
	);
}

async function runNative<T extends { sha256: string; size: number }>(
	call: (to: string, id: string) => Promise<T>,
	backend: OriginalsBackend,
	{ signal, onBytes }: CopyOptions,
	codes: string[],
): Promise<StreamedPart & Omit<T, "sha256" | "size">> {
	if (signal?.aborted) throw cancelled();
	const part = partName();
	const id = part;
	const listener = await OriginalImport.addListener("progress", (event) => {
		if (event.id === id) onBytes?.(event.bytes);
	});
	const cancel = () => void OriginalImport.cancel({ id }).catch(() => {});
	signal?.addEventListener("abort", cancel, { once: true });
	try {
		if (signal?.aborted) throw cancelled();
		const result = await call(`${ORIGINALS_DIR}/${part}`, id);
		if (signal?.aborted) {
			await backend.remove(part).catch(() => {});
			throw cancelled();
		}
		return {
			...result,
			commit: (name) => backend.rename(part, name),
			discard: () => backend.remove(part),
		};
	} catch (err) {
		// The plugin removes its part on failure; this covers one it left behind anyway.
		await backend.remove(part).catch(() => {});
		if (signal?.aborted) throw cancelled();
		throw new Error(passedOn(err, ...codes) ?? "FILE_READ_FAILED");
	} finally {
		signal?.removeEventListener("abort", cancel);
		void listener.remove().catch(() => {});
	}
}

/** The desktop app copies through its shell, every other web page into OPFS. */
export function copyFile(
	file: Blob,
	backend: OriginalsBackend,
	options: CopyOptions = {},
): Promise<StreamedPart> {
	return getDesktopBridge() ? copyDesktop(file, backend, options) : copyWeb(file, backend, options);
}

const DESKTOP_CODES = ["CANCELLED", "STORAGE_FULL", "FILE_TOO_LARGE", "FILE_READ_FAILED"];

/**
 * Desktop: the main process copies the file from disk and hashes it in the same
 * pass; its bytes never enter the page. A File made by the page (no path on
 * disk) goes in by appends instead.
 */
async function copyDesktop(
	file: Blob,
	backend: OriginalsBackend,
	options: CopyOptions,
): Promise<StreamedPart> {
	const { signal, onBytes } = options;
	const originals = getDesktopBridge()?.originals;
	if (!originals) throw new Error("PAGE_FILES_UNSUPPORTED");
	if (signal?.aborted) throw cancelled();
	if (!(file instanceof File)) return copyOnMainThread(file, backend, options);
	const id = partName().replace(/\.part$/, "");
	const unsubscribe = originals.onImportProgress((progress) => {
		if (progress.id === id) onBytes?.(progress.bytes);
	});
	const cancel = () => void originals.cancelImport(id).catch(() => {});
	signal?.addEventListener("abort", cancel, { once: true });
	try {
		const copied = await originals.importFile(file, id, COPY_MAX_BYTES);
		if (!copied) return await copyOnMainThread(file, backend, options);
		const { part } = copied;
		if (signal?.aborted) {
			await backend.remove(part).catch(() => {});
			throw cancelled();
		}
		return {
			sha256: copied.sha256,
			size: copied.size,
			commit: (name) => backend.rename(part, name),
			discard: () => backend.remove(part),
		};
	} catch (err) {
		if (signal?.aborted) throw cancelled();
		const code =
			err instanceof Error ? DESKTOP_CODES.find((c) => err.message.includes(c)) : undefined;
		throw new Error(code ?? "FILE_READ_FAILED");
	} finally {
		signal?.removeEventListener("abort", cancel);
		unsubscribe();
	}
}

/**
 * Web: the picked file streamed into OPFS by a worker through a sync access
 * handle, which writes in place (spike LESE-262.22). Where the browser has no
 * sync handle, the stream goes through `createWritable` on the main thread,
 * which stages its own copy first and so peaks higher.
 */
const passedOn = (err: unknown, ...codes: string[]) =>
	err instanceof Error && codes.includes(err.message) ? err.message : null;

export async function copyWeb(
	file: Blob,
	backend: OriginalsBackend,
	options: CopyOptions = {},
): Promise<StreamedPart> {
	if (options.signal?.aborted) throw cancelled();
	const viaWorker = await copyInWorker(file, backend, options);
	return viaWorker ?? copyOnMainThread(file, backend, options);
}

async function copyInWorker(
	file: Blob,
	backend: OriginalsBackend,
	{ signal, onBytes }: CopyOptions,
): Promise<StreamedPart | null> {
	if (typeof Worker === "undefined") return null;
	const dir = await originalsDirectory(true);
	if (!dir) throw new Error("PAGE_FILES_UNSUPPORTED");
	const part = partName();
	const handle = await dir.getFileHandle(part, { create: true });
	const { default: CopyWorker } = await import("./copy.worker?worker");
	const worker: Worker = new CopyWorker();
	const discard = () => backend.remove(part);
	const result = await new Promise<CopyResponse>((resolve) => {
		const stop = () => worker.postMessage({ kind: "cancel" } satisfies CopyRequest);
		signal?.addEventListener("abort", stop, { once: true });
		worker.onmessage = (event: MessageEvent<CopyResponse>) => {
			if (event.data.kind === "progress") {
				onBytes?.(event.data.bytes);
				return;
			}
			signal?.removeEventListener("abort", stop);
			resolve(event.data);
		};
		worker.onerror = () => {
			signal?.removeEventListener("abort", stop);
			resolve({ kind: "failed", code: "FILE_READ_FAILED" });
		};
		if (signal?.aborted) resolve({ kind: "cancelled" });
		else
			worker.postMessage({
				kind: "copy",
				file,
				handle,
				maxBytes: COPY_MAX_BYTES,
			} satisfies CopyRequest);
	}).finally(() => worker.terminate());
	if (result.kind === "done" && !signal?.aborted) {
		return {
			sha256: result.sha256,
			size: result.size,
			commit: (name) => backend.rename(part, name),
			discard,
		};
	}
	await discard().catch(() => {});
	if (signal?.aborted) throw cancelled();
	if (result.kind === "failed" && result.code === "UNSUPPORTED") return null;
	throw new Error(result.kind === "failed" ? result.code : "FILE_READ_FAILED");
}

async function copyOnMainThread(
	file: Blob,
	backend: OriginalsBackend,
	{ signal, onBytes }: CopyOptions,
): Promise<StreamedPart> {
	const writer = await backend.begin();
	const hasher = createSha256();
	let size = 0;
	try {
		const reader = file.stream().getReader();
		try {
			for (;;) {
				if (signal?.aborted) throw cancelled();
				const { done, value } = await reader.read();
				if (done) break;
				if (size + value.byteLength > COPY_MAX_BYTES) throw new Error("FILE_TOO_LARGE");
				hasher.update(value);
				await writer.append(value);
				size += value.byteLength;
				onBytes?.(size);
			}
		} finally {
			await reader.cancel().catch(() => {});
		}
	} catch (err) {
		await writer.abort();
		const isFull = err instanceof DOMException && err.name === "QuotaExceededError";
		throw new Error(
			isFull
				? "STORAGE_FULL"
				: (passedOn(err, "CANCELLED", "FILE_TOO_LARGE") ?? "FILE_READ_FAILED"),
		);
	}
	return {
		sha256: hasher.hex(),
		size,
		commit: (name) => writer.commit(name),
		discard: () => writer.abort(),
	};
}

/** Bytes this device can still store originals in; null when it cannot say. */
export async function freeBytes(): Promise<number | null> {
	try {
		if (Capacitor.isNativePlatform()) return (await OriginalImport.freeBytes()).bytes;
		const desktop = getDesktopBridge();
		if (desktop) return await desktop.originals.freeBytes();
		const estimate = await navigator.storage?.estimate?.();
		if (estimate?.quota === undefined || estimate.usage === undefined) return null;
		return estimate.quota - estimate.usage;
	} catch {
		return null;
	}
}
