import { DEVICE_MESSAGE } from "./page-errors";

const PAGE_FAIL_MESSAGE = {
	device: DEVICE_MESSAGE,
	connection: "This page can't be loaded from your storage. Check the connection.",
	"keep-offline": "This page can't be read in parts. Turn on Keep offline in Book details.",
	page: "This page can't be shown.",
	"no-size": "This page can't be shown: the file doesn't say how large it is.",
	"too-large": "This page can't be shown: it's too large.",
	"not-image": "This page can't be shown: it's not a picture this app can read.",
	damaged: "This page can't be shown: it's damaged in the file.",
	encrypted: "This page can't be shown: the file is protected with a password.",
	"no-canvas": "This page can't be shown: this device can't draw pages.",
	missing: "This page can't be shown: the catalog doesn't have it.",
} as const;

/** Why one page did not draw: `device`/`connection` when its bytes did not come, `page` when a retry may pass, the rest the file's or device's own. */
export type PageFailReason = keyof typeof PAGE_FAIL_MESSAGE;

const PAGE_FAIL_OF_CODE = new Map<string, PageFailReason>([
	["FILE_READ_FAILED", "device"],
	["SOURCE", "connection"],
	["SOURCE_NO_RANGES", "keep-offline"],
	["EPUB_FIXED_LAYOUT", "no-size"],
	["IMPORT_TOO_LARGE", "too-large"],
	["COMIC_PAGE_TOO_LARGE", "too-large"],
	["COMIC_PAGE_NOT_IMAGE", "not-image"],
	["COMIC_UNSUPPORTED", "not-image"],
	["COMIC_DAMAGED", "damaged"],
	["COMIC_ENCRYPTED", "encrypted"],
	["COMIC_PAGE_NO_CANVAS", "no-canvas"],
	["PAGE_NOT_IN_STREAM", "missing"],
]);

const codeOf = (err: Error) => err.message.replace(/^SOURCE_(?!NO_RANGES$)\w+$/, "SOURCE");
export const pageFailReasonOf = (err: unknown): PageFailReason =>
	(err instanceof Error && PAGE_FAIL_OF_CODE.get(codeOf(err))) || "page";
export const pageFailMessage = (reason: PageFailReason) => PAGE_FAIL_MESSAGE[reason];
export const pageFailRetries = (r: PageFailReason) => ["device", "connection", "page"].includes(r);
