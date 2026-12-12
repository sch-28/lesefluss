import { Capacitor } from "@capacitor/core";
import { PAGE_FILE_CAPS } from "@lesefluss/core";
import { getDesktopBridge } from "../desktop";
import { adoptPart, openOriginal, platformBackend, releaseOriginal } from "../originals";
import type { OriginalsBackend } from "../originals/paths";
import {
	type ConvertedPart,
	type CopyOptions,
	freeBytes,
	type StreamedPart,
} from "../originals/stream";
import { ensurePersisted } from "../storage-persistence";
import { parse } from "./pipeline";
import type { PickedFile } from "./sources/file-picker";
import {
	assertCanStore,
	assertNamedIfGeneric,
	assertNotPlainRar,
	isCbr,
	routeOf,
} from "./sources/plan-import";
import type { StagedImport } from "./types";

/** The copy's share of the progress bar; the parse fills the rest. */
const COPY_SHARE = 50;

const cancelled = () => new Error("CANCELLED");

const CBZ_MIME_TYPE = "application/vnd.comicbook+zip";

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
	if (isCbr(picked)) {
		const convert = cbrConverter(picked);
		onStored?.();
		return untilAborted(parseStored(picked, "cbz", onProgress, signal, convert), signal);
	}
	assertNotPlainRar(picked);
	assertNamedIfGeneric(picked);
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

export type Store = (
	backend: OriginalsBackend,
	options: CopyOptions,
) => Promise<StreamedPart | ConvertedPart>;

/**
 * How a picked CBR becomes a CBZ, or why it cannot here: only the Android app
 * converts one, and only up to the CBZ cap.
 */
export function cbrConverter(picked: PickedFile): Store {
	const { convertCbr } = picked;
	if (!convertCbr) throw new Error("CBR_UNSUPPORTED");
	if (picked.size > PAGE_FILE_CAPS.cbz) throw new Error("COMIC_TOO_LARGE");
	return (backend, options) => convertCbr(backend, options);
}

/** A converted CBR is parsed as the CBZ it became. */
function asCbz(name: string): string {
	return `${name.replace(/\.cbr$/i, "")}.cbz`;
}

async function parseStored(
	picked: PickedFile,
	extension: string,
	onProgress?: (pct: number) => void,
	signal?: AbortSignal,
	store: Store = (backend, options) => picked.copyInto(backend, options),
): Promise<StagedImport> {
	const backend = platformBackend();
	assertCanStore(picked.size, { hasStore: !!backend, freeBytes: await freeBytes() });
	if (!backend) throw new Error("PAGE_FILES_UNSUPPORTED");
	const mayBeCleared =
		!Capacitor.isNativePlatform() && !getDesktopBridge() && (await ensurePersisted()) === false;

	const part = await store(backend, {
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
		const converted = "sourceSha256" in part;
		const staged = await parse(
			converted
				? { kind: "range", source, fileName: asCbz(picked.name), mimeType: CBZ_MIME_TYPE }
				: { kind: "range", source, fileName: picked.name, mimeType: picked.mimeType },
			{},
			(pct) => onProgress?.(COPY_SHARE + Math.round((pct * (100 - COPY_SHARE)) / 100)),
		);
		return {
			...staged,
			stored: {
				filePath: kept.filePath,
				sha256: kept.sha256,
				format: extension,
				...(converted && { sourceSha256: part.sourceSha256 }),
			},
			cleanup: release,
			mayBeCleared: mayBeCleared || undefined,
		};
	} catch (err) {
		release();
		throw err;
	}
}
