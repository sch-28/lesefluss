export const DEVICE_MESSAGE = "This file can't be shown on this device.";

/**
 * Why a book's pages could not be opened; each names its own message.
 * `device`: the file's ranges could not be read here, or came back wrong.
 */
export type PagesOpenError = "too-large" | "encrypted" | "damaged" | "unreadable" | "device";

export const OPEN_FAILED_WHY: Record<PagesOpenError, string> = {
	"too-large": "The file is too large to show as pages.",
	encrypted: "The file is protected with a password.",
	damaged: "The file is damaged.",
	unreadable: "The file could not be read.",
	device: DEVICE_MESSAGE,
};

export class PagesOpenFailure extends Error {
	constructor(readonly reason: PagesOpenError) {
		super(reason);
	}
}

const COMIC_DAMAGE = new Set([
	"COMIC_DAMAGED",
	"COMIC_UNSUPPORTED",
	"COMIC_NO_PAGES",
	"EPUB_FIXED_LAYOUT",
]);

export function pagesOpenErrorOf(err: unknown): PagesOpenError {
	const code = err instanceof Error ? err.message : "";
	if (code === "PDF_TOO_LARGE" || code === "PDF_DAMAGED_TOO_LARGE" || code === "IMPORT_TOO_LARGE")
		return "too-large";
	if (code === "PDF_ENCRYPTED" || code === "COMIC_ENCRYPTED") return "encrypted";
	if (code === "PDF_DAMAGED" || COMIC_DAMAGE.has(code)) return "damaged";
	if (code === "FILE_READ_FAILED") return "device";
	return "unreadable";
}

/** Why one page did not draw: `device` as above, else the page itself. */
export type PageFailReason = "device" | "page";

export function pageFailReasonOf(err: unknown): PageFailReason {
	return err instanceof Error && err.message === "FILE_READ_FAILED" ? "device" : "page";
}

export const pageFailMessage = (reason: PageFailReason) =>
	reason === "device" ? DEVICE_MESSAGE : "This page can't be shown.";
