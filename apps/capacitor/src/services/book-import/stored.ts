import { Capacitor } from "@capacitor/core";
import { adoptPart, openOriginal, platformBackend, releaseOriginal } from "../originals";
import { freeBytes } from "../originals/stream";
import { ensurePersisted } from "../storage-persistence";
import { parse } from "./pipeline";
import type { PickedFile } from "./sources/file-picker";
import { assertCanStore, assertNotPlainZip, routeOf } from "./sources/plan-import";
import type { StagedImport } from "./types";

/** The copy's share of the progress bar; the parse fills the rest. */
const COPY_SHARE = 50;

const cancelled = () => new Error("CANCELLED");

export type PickedFileOptions = {
	onProgress?: (pct: number) => void;
	signal?: AbortSignal;
	/** The file takes the stored route: a copy long enough to offer a way out of. */
	onStored?: () => void;
};

/**
 * Parse a picked file. A small one is read whole as always; a page file past
 * the text limit is copied into the originals store, hashed on the way, and
 * parsed from there by ranges, so it never sits in memory.
 *
 * An abort rejects at once with `CANCELLED`; work already running finishes in
 * the background and drops whatever it stored.
 */
export function parsePickedFile(
	picked: PickedFile,
	{ onProgress, signal, onStored }: PickedFileOptions = {},
): Promise<StagedImport> {
	assertNotPlainZip(picked);
	const route = routeOf(picked);
	if (route.kind === "stored") onStored?.();
	const work =
		route.kind === "whole"
			? picked
					.readWhole()
					.then((bytes) =>
						parse(
							{ kind: "bytes", bytes, fileName: picked.name, mimeType: picked.mimeType },
							{},
							onProgress,
						),
					)
			: parseStored(picked, route.extension, onProgress, signal);
	return untilAborted(work, signal);
}

function untilAborted(work: Promise<StagedImport>, signal?: AbortSignal): Promise<StagedImport> {
	if (!signal) return work;
	if (signal.aborted) {
		void work.then(
			(staged) => staged.cleanup?.(),
			() => {},
		);
		return Promise.reject(cancelled());
	}
	return new Promise((resolve, reject) => {
		const onAbort = () => reject(cancelled());
		signal.addEventListener("abort", onAbort, { once: true });
		work.then(
			(staged) => {
				signal.removeEventListener("abort", onAbort);
				if (signal.aborted) {
					staged.cleanup?.();
					return;
				}
				resolve(staged);
			},
			(err) => {
				signal.removeEventListener("abort", onAbort);
				reject(signal.aborted ? cancelled() : err);
			},
		);
	});
}

async function parseStored(
	picked: PickedFile,
	extension: string,
	onProgress?: (pct: number) => void,
	signal?: AbortSignal,
): Promise<StagedImport> {
	const backend = platformBackend();
	assertCanStore(picked.size, { hasStore: !!backend, freeBytes: await freeBytes() });
	if (!backend) throw new Error("PAGE_FILES_UNSUPPORTED");
	const mayBeCleared = !Capacitor.isNativePlatform() && (await ensurePersisted()) === false;

	const part = await picked.copyInto(backend, {
		signal,
		onBytes: (copied) => onProgress?.(Math.round((copied / picked.size) * COPY_SHARE)),
	});
	if (signal?.aborted) {
		await part.discard().catch(() => {});
		throw cancelled();
	}
	const kept = await adoptPart(part, extension, backend);
	const release = () => {
		kept.done();
		void releaseOriginal(kept.filePath, null).catch(() => {});
	};
	try {
		const source = await openOriginal(kept.filePath);
		const staged = await parse(
			{ kind: "range", source, fileName: picked.name, mimeType: picked.mimeType },
			{},
			(pct) => onProgress?.(COPY_SHARE + Math.round((pct * (100 - COPY_SHARE)) / 100)),
		);
		return {
			...staged,
			stored: { filePath: kept.filePath, sha256: kept.sha256, format: extension },
			cleanup: release,
			mayBeCleared: mayBeCleared || undefined,
		};
	} catch (err) {
		release();
		throw err;
	}
}
