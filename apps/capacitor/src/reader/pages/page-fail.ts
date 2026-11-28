import { DEVICE_MESSAGE } from "./page-errors";

const PAGE_FAIL_MESSAGE = {
	device: DEVICE_MESSAGE,
	page: "This page can't be shown.",
	"no-size": "This page can't be shown: the file doesn't say how large it is.",
	"too-large": "This page can't be shown: it's too large.",
	"not-image": "This page can't be shown: it's not a picture this app can read.",
	damaged: "This page can't be shown: it's damaged in the file.",
	encrypted: "This page can't be shown: the file is protected with a password.",
	"no-canvas": "This page can't be shown: this device can't draw pages.",
} as const;

/**
 * Why one page did not draw: `device` when this device could not read the file, `page` for a failure a retry
 * may get past, `no-canvas` when this device cannot draw at all, and the rest for what the file itself holds.
 */
export type PageFailReason = keyof typeof PAGE_FAIL_MESSAGE;

const PAGE_FAIL_OF_CODE = new Map<string, PageFailReason>([
	["FILE_READ_FAILED", "device"],
	["EPUB_FIXED_LAYOUT", "no-size"],
	["IMPORT_TOO_LARGE", "too-large"],
	["COMIC_PAGE_TOO_LARGE", "too-large"],
	["COMIC_PAGE_NOT_IMAGE", "not-image"],
	["COMIC_UNSUPPORTED", "not-image"],
	["COMIC_DAMAGED", "damaged"],
	["COMIC_ENCRYPTED", "encrypted"],
	["COMIC_PAGE_NO_CANVAS", "no-canvas"],
]);

export function pageFailReasonOf(err: unknown): PageFailReason {
	return (err instanceof Error && PAGE_FAIL_OF_CODE.get(err.message)) || "page";
}

export const pageFailMessage = (reason: PageFailReason) => PAGE_FAIL_MESSAGE[reason];

export const pageFailRetries = (reason: PageFailReason) => reason === "device" || reason === "page";
