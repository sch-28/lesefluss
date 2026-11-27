import { PAGE_FILE_CAPS, TEXT_IMPORT_MAX_BYTES } from "@lesefluss/core";
import { MAX_ENTRY_BYTES } from "./unzip";

/** A restore copies the picked file into the WebView whole; past this it may not fit. */
export const MAX_BACKUP_BYTES = 1024 * 1024 * 1024;

/** Large enough to keep the worker round trips few, small enough that one piece never strains memory. */
export const FILE_CHUNK_BYTES = 4 * 1024 * 1024;

/** The largest original a restore takes, and so the largest one a backup writes. */
export function originalCap(fileFormat: string): number {
	const caps: Readonly<Record<string, number>> = PAGE_FILE_CAPS;
	const cap = Object.keys(caps).includes(fileFormat) ? caps[fileFormat] : TEXT_IMPORT_MAX_BYTES;
	return Math.min(cap, MAX_ENTRY_BYTES);
}

/** The bytes as an ArrayBuffer of their own, copied only when they are a view into a larger one. */
export function ownBuffer(bytes: Uint8Array): ArrayBuffer {
	return bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
		? (bytes.buffer as ArrayBuffer)
		: // A copy, never `slice()`: on a Node Buffer that is another view of the same pool.
			(new Uint8Array(bytes).buffer as ArrayBuffer);
}
