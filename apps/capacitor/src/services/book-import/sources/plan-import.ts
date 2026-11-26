import { PAGE_FILE_CAPS, TEXT_IMPORT_MAX_BYTES } from "@lesefluss/core";

export type PickedFileInfo = { name: string; mimeType?: string; size: number };

/**
 * How a picked file is imported: read whole into memory as before, or, for a
 * page file past the text limit, copied into the originals store first and
 * parsed from there by ranges.
 */
export type ImportRoute = { kind: "whole" } | { kind: "stored"; extension: "pdf" };

const isPdf = ({ name, mimeType }: PickedFileInfo) =>
	mimeType === "application/pdf" || /\.pdf$/i.test(name);

/** Throws `PDF_TOO_LARGE` past the page-file cap, `FILE_TOO_LARGE` for any other large file. */
export function routeOf(file: PickedFileInfo): ImportRoute {
	if (file.size <= TEXT_IMPORT_MAX_BYTES) return { kind: "whole" };
	if (!isPdf(file)) throw new Error("FILE_TOO_LARGE");
	if (file.size > PAGE_FILE_CAPS.pdf) throw new Error("PDF_TOO_LARGE");
	return { kind: "stored", extension: "pdf" };
}

/**
 * Refuses a stored import before a byte is copied: `PAGE_FILES_UNSUPPORTED`
 * without a store, `STORAGE_FULL` when the device says the file will not fit.
 * An unknown free space lets the copy try; a full disk then fails it cleanly.
 */
export function assertCanStore(
	size: number,
	{ hasStore, freeBytes }: { hasStore: boolean; freeBytes: number | null },
): void {
	if (!hasStore) throw new Error("PAGE_FILES_UNSUPPORTED");
	if (freeBytes !== null && freeBytes < size) throw new Error("STORAGE_FULL");
}
