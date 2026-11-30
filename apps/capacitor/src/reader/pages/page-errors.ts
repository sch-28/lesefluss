export const DEVICE_MESSAGE = "This file can't be shown on this device.";

/**
 * Why a book's pages could not be opened; each names its own message.
 * `device`: the file's ranges could not be read here, or came back wrong.
 * A streamed file's own: `keep-offline` when it can't be read in parts, `storage` when it did not come.
 */
type FileError = "too-large" | "encrypted" | "damaged" | "unreadable" | "device";
export type PagesOpenError = FileError | "keep-offline" | "storage";

export const OPEN_FAILED_WHY: Record<PagesOpenError, string> = {
	"too-large": "The file is too large to show as pages.",
	encrypted: "The file is protected with a password.",
	damaged: "The file is damaged.",
	unreadable: "The file could not be read.",
	device: DEVICE_MESSAGE,
	"keep-offline":
		"The file can't be read in parts from your storage. Turn on Keep offline in Book details to read it.",
	storage: "It couldn't be loaded from your storage. Check the connection and try again.",
};

/** Only a streamed file's failure may pass when tried again; the others are the file's own. */
export const openRetries = (reason: PagesOpenError) => reason === "storage";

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
	if (code === "SOURCE_NO_RANGES" || code === "STREAM_KEEP_OFFLINE") return "keep-offline";
	return code.startsWith("SOURCE_") ? "storage" : "unreadable";
}
