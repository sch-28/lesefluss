import { Capacitor } from "@capacitor/core";
import {
	ANDROID_ONLY_FILE_EXTENSIONS,
	BOOK_FILE_EXTENSIONS,
	isZippedFb2Name,
} from "@lesefluss/book-import";

export function extensionOf(name: string): string {
	return /\.([a-z0-9]{1,8})$/i.exec(name)?.[1]?.toLowerCase() ?? "";
}

/** A file this app reads at all, on some platform: folders show only these. */
export function isBookFileName(name: string): boolean {
	const ext = extensionOf(name);
	return (
		BOOK_FILE_EXTENSIONS.includes(ext) ||
		ANDROID_ONLY_FILE_EXTENSIONS.includes(ext) ||
		isZippedFb2Name(name)
	);
}

export const CBR_ANDROID_ONLY = "CBR comics import in the Android app only";

/** Why a readable format still cannot be imported here; undefined when it can. */
export function platformReason(name: string): string | undefined {
	if (ANDROID_ONLY_FILE_EXTENSIONS.includes(extensionOf(name)) && !canConvertCbr()) {
		return CBR_ANDROID_ONLY;
	}
	return undefined;
}

export const canConvertCbr = () => Capacitor.getPlatform() === "android";

// Catalogs name a CBZ or CBR by the generic archive types more often than by the comic ones;
// a zip named "cbz" that holds an FB2 is told apart by its entries at import.
const EXTENSION_BY_MIME: Record<string, string> = Object.assign(Object.create(null), {
	"application/epub+zip": "epub",
	"application/pdf": "pdf",
	"application/vnd.comicbook+zip": "cbz",
	"application/x-cbz": "cbz",
	"application/zip": "cbz",
	"application/vnd.comicbook-rar": "cbr",
	"application/x-cbr": "cbr",
	"application/x-rar-compressed": "cbr",
	"application/vnd.rar": "cbr",
	"text/plain": "txt",
	"text/markdown": "md",
	"text/html": "html",
	"application/xhtml+xml": "html",
	"application/x-fictionbook+xml": "fb2",
	"application/x-fictionbook": "fb2",
	"application/fb2": "fb2",
	"text/fb2+xml": "fb2",
	"application/fb2+zip": "fbz",
	"application/x-zip-compressed-fb2": "fbz",
	"application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
	"application/x-mobipocket-ebook": "mobi",
	"application/vnd.amazon.ebook": "azw",
	"application/vnd.amazon.mobi8-ebook": "azw3",
});

/** The file extension a catalog's MIME type stands for, or null for a format this app does not read. */
export function extensionForMime(mime: string): string | null {
	return EXTENSION_BY_MIME[mime.split(";")[0]?.trim().toLowerCase() ?? ""] ?? null;
}
