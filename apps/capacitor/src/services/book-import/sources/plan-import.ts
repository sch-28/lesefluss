import { bookFormatForFileName, CBR_MIME_TYPES, isKfxName } from "@lesefluss/book-import";
import { PAGE_FILE_CAPS, type PageFileFormat, TEXT_IMPORT_MAX_BYTES } from "@lesefluss/core";

export type PickedFileInfo = { name: string; mimeType?: string; size: number };

/**
 * How a picked file is imported: read whole into memory as before, or, for a
 * page file past the text limit, copied into the originals store first and
 * parsed from there by ranges.
 */
export type ImportRoute = { kind: "whole" } | { kind: "stored"; extension: PageFileFormat };

const CBZ_MIME_TYPES = new Set(["application/vnd.comicbook+zip", "application/x-cbz"]);

function pageFormatOf({ name, mimeType }: PickedFileInfo): PageFileFormat | null {
	if (mimeType === "application/pdf" || /\.pdf$/i.test(name)) return "pdf";
	if (CBZ_MIME_TYPES.has(mimeType ?? "") || /\.cbz$/i.test(name)) return "cbz";
	return null;
}

const TOO_LARGE: Record<PageFileFormat, string> = { pdf: "PDF_TOO_LARGE", cbz: "COMIC_TOO_LARGE" };

/** A RAR comic: by its comic MIME type or a .cbr name. It is converted at import, never read whole. */
export function isCbr({ name, mimeType }: Pick<PickedFileInfo, "name" | "mimeType">): boolean {
	return CBR_MIME_TYPES.includes(mimeType ?? "") || /\.cbr$/i.test(name);
}

/**
 * The picker offers plain rars because many file managers call a .cbr one;
 * only a comic name makes it a comic, so any other is refused by name. A plain
 * zip goes on to the parser, which tells a zipped FB2 by its entries and
 * refuses any other zip with `ZIP_NOT_COMIC`.
 */
export function assertNotPlainRar({ name }: PickedFileInfo): void {
	if (/\.rar$/i.test(name)) throw new Error("RAR_NOT_COMIC");
}

/**
 * Android names a file type it doesn't know (an FB2 most often) a generic
 * binary, so the picker offers every such file; only a book name or a zip
 * makes one worth reading.
 */
export function assertNamedIfGeneric({ name, mimeType }: PickedFileInfo): void {
	if (mimeType !== "application/octet-stream") return;
	if (!bookFormatForFileName(name) && !isKfxName(name) && !/\.zip$/i.test(name)) {
		throw new Error("FORMAT_UNSUPPORTED");
	}
}

/** Throws `PDF_TOO_LARGE` or `COMIC_TOO_LARGE` past the page-file cap, `FILE_TOO_LARGE` for any other large file. */
export function routeOf(file: PickedFileInfo): ImportRoute {
	if (file.size <= TEXT_IMPORT_MAX_BYTES) return { kind: "whole" };
	const format = pageFormatOf(file);
	if (!format) throw new Error("FILE_TOO_LARGE");
	if (file.size > PAGE_FILE_CAPS[format]) throw new Error(TOO_LARGE[format]);
	return { kind: "stored", extension: format };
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
