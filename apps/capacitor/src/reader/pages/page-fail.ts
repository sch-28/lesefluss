import { DEVICE_MESSAGE } from "./page-errors";

/**
 * Why one page did not draw: `device` when this device could not read the file, `page` for a failure a retry
 * may get past, and the rest for what the file itself holds, which no retry changes.
 */
export type PageFailReason = "device" | "page" | "no-size" | "too-large" | "not-image" | "damaged";

const PAGE_FAIL_OF_CODE = new Map<string, PageFailReason>([
	["FILE_READ_FAILED", "device"],
	["EPUB_FIXED_LAYOUT", "no-size"],
	["IMPORT_TOO_LARGE", "too-large"],
	["COMIC_PAGE_TOO_LARGE", "too-large"],
	["COMIC_PAGE_NOT_IMAGE", "not-image"],
	["COMIC_UNSUPPORTED", "not-image"],
	["COMIC_DAMAGED", "damaged"],
]);

export function pageFailReasonOf(err: unknown): PageFailReason {
	return (err instanceof Error && PAGE_FAIL_OF_CODE.get(err.message)) || "page";
}

const PAGE_FAIL_MESSAGE: Record<PageFailReason, string> = {
	device: DEVICE_MESSAGE,
	page: "This page can't be shown.",
	"no-size": "This page can't be shown: the file doesn't say how large it is.",
	"too-large": "This page can't be shown: it is too large.",
	"not-image": "This page can't be shown: it is not a picture this app can read.",
	damaged: "This page can't be shown: it is damaged in the file.",
};

export const pageFailMessage = (reason: PageFailReason) => PAGE_FAIL_MESSAGE[reason];

/** Whether drawing the page again could succeed. */
export const pageFailRetries = (reason: PageFailReason) => reason === "device" || reason === "page";
