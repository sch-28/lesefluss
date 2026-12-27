/**
 * Error codes thrown by any source/parser in the book-import subsystem and
 * how the UI should react to each. Source-agnostic: a `PDF_ENCRYPTED` thrown
 * from the file picker, a catalog import, a folder scan, or a future URL→PDF
 * path all produce the same message.
 *
 * - `color: "warning"` for expected user states (no input, unsupported
 *   format variant, input rejected by a guard).
 * - Codes not listed here fall through to the generic "Import Failed" alert.
 */
export const ERROR_TOASTS: Record<string, { msg: string; color: "warning" | "danger" }> = {
	EMPTY: { msg: "Nothing to paste", color: "warning" },
	INVALID_URL: { msg: "That doesn't look like a URL", color: "warning" },
	TOO_LARGE: { msg: "Page too large to import", color: "warning" },
	FILE_TOO_LARGE: { msg: "File too large to import", color: "warning" },
	FILE_READ_FAILED: { msg: "Couldn't read this file", color: "warning" },
	FILE_EMPTY: { msg: "This file has no text to read", color: "warning" },
	PDF_ENCRYPTED: { msg: "Password-protected PDFs aren't supported", color: "warning" },
	PDF_NO_TEXT: { msg: "This PDF has no selectable text", color: "warning" },
	PDF_DAMAGED: { msg: "This PDF is damaged and can't be opened", color: "warning" },
	PDF_DAMAGED_TOO_LARGE: { msg: "This PDF is damaged and too large to open", color: "warning" },
	PDF_TOO_LARGE: { msg: "This PDF is too large to open", color: "warning" },
	COMIC_TOO_LARGE: {
		msg: "This comic is too large to open. Nothing was saved. If it's in your storage, import it with Stream from your storage.",
		color: "warning",
	},
	REMOTE_TOO_LARGE_HERE: {
		msg: "Files this large import from your storage in the Android and desktop apps only",
		color: "warning",
	},
	COMIC_ENCRYPTED: { msg: "Password-protected comics aren't supported", color: "warning" },
	COMIC_DAMAGED: { msg: "This comic is damaged and can't be opened", color: "warning" },
	COMIC_UNSUPPORTED: {
		msg: "This comic is packed in a way that isn't supported",
		color: "warning",
	},
	COMIC_NO_PAGES: { msg: "This comic has no pages to show", color: "warning" },
	ZIP_NOT_COMIC: {
		msg: "This zip holds no book that can be imported. A comic needs the .cbz name",
		color: "warning",
	},
	IMPORT_DAMAGED: { msg: "This file is damaged and can't be opened", color: "warning" },
	IMPORT_PASSWORD: {
		msg: "This document is password-protected and can't be opened",
		color: "warning",
	},
	IMPORT_DRM: {
		msg: "This book is copy-protected (DRM) and can't be opened",
		color: "warning",
	},
	IMPORT_KFX: {
		msg: "Kindle KFX books can't be imported. Convert the book to AZW3 or EPUB first",
		color: "warning",
	},
	IMPORT_UNSAFE_XML: {
		msg: "This file declares its own entities, which can't be imported safely",
		color: "warning",
	},
	IMPORT_TOO_DEEP: { msg: "This file nests too deeply to open", color: "warning" },
	IMPORT_IMAGE_TOO_LARGE: {
		msg: "This book holds an image too large to import. Nothing was saved",
		color: "warning",
	},
	RAR_NOT_COMIC: {
		msg: "RAR files can't be imported. A comic needs the .cbr name",
		color: "warning",
	},
	CBR_MULTIVOLUME: {
		msg: "This comic is split into parts. Only a single-file CBR can be imported",
		color: "warning",
	},
	CBR_UNSUPPORTED: {
		msg: "This CBR comic can only be imported in the Android app for now. Convert it to CBZ to import it here",
		color: "warning",
	},
	CBR_FILE_ANDROID_ONLY: {
		msg: "This comic was made from a CBR, which only the Android app can read for now. Open it there",
		color: "warning",
	},
	PAGE_FILES_UNSUPPORTED: { msg: "This browser can't store page files", color: "warning" },
	STORAGE_FULL: { msg: "Not enough free space for this file", color: "warning" },
	EPUB_INVALID: { msg: "This EPUB file is corrupted or unsupported", color: "warning" },
	EPUB_FIXED_LAYOUT: {
		msg: "This fixed-layout EPUB has a page that can't be shown",
		color: "warning",
	},
	EPUB_STYLE_FAILED: {
		msg: "Couldn't lay out this EPUB. Try again",
		color: "warning",
	},
	IMPORT_TOO_LARGE: {
		msg: "This file unpacks to more than can be imported. Nothing was saved. If it's a comic in your storage, import it with Stream from your storage.",
		color: "warning",
	},
	READING_LIST_NOT_CBL: { msg: "Only .cbl reading orders can be imported", color: "warning" },
	READING_LIST_BROKEN: {
		msg: "This reading order is damaged or not a ComicRack list. Nothing was saved",
		color: "warning",
	},
	READING_LIST_TOO_LARGE: {
		msg: "This reading order is too large to import. Nothing was saved",
		color: "warning",
	},
	READING_LIST_EMPTY: {
		msg: "This reading order names no issues. Nothing was saved",
		color: "warning",
	},
	READING_ORDER_HOST_NOT_ALLOWED: {
		msg: "Reading orders import from comicbookreadingorders.com only. Copy the list and paste it instead",
		color: "warning",
	},
	READING_ORDER_FETCH_FAILED: {
		msg: "Couldn't load that page. Check the link, or copy the list and paste it",
		color: "warning",
	},
	READING_ORDER_TIMEOUT: {
		msg: "That page took too long to answer. Try again, or copy the list and paste it",
		color: "warning",
	},
	READING_ORDER_TOO_LARGE: { msg: "That page is too large to import", color: "warning" },
	READING_ORDER_NOT_HTML: { msg: "That link isn't a reading-order page", color: "warning" },
	READING_ORDER_NO_READING_ORDER: {
		msg: "No reading order was found on that page",
		color: "warning",
	},
	READING_ORDER_RATE_LIMITED: {
		msg: "Too many pages loaded at once. Wait a minute and try again",
		color: "warning",
	},
	COLLECTION_ENTRIES_FULL: {
		msg: "Your collections hold too many issues to sync another list this long. Nothing was saved",
		color: "warning",
	},
	IMPORT_TIMEOUT: {
		msg: "Importing this file took too long and was stopped. Nothing was saved",
		color: "warning",
	},
	FORMAT_UNSUPPORTED: { msg: "This format can't be imported", color: "warning" },
	SOURCE_NOT_SET_UP: {
		msg: "This connection isn't set up on this device. Add its keys in Settings → Your storage",
		color: "warning",
	},
	SOURCE_UNREACHABLE: { msg: "Couldn't reach your storage. Nothing was saved", color: "warning" },
	SOURCE_LOGIN_NEEDED: {
		msg: "Your storage needs a name and password. Add them in Settings → Your storage",
		color: "warning",
	},
	SOURCE_LOGIN_REJECTED: {
		msg: "Your storage turned down the login. Check it in Settings → Your storage",
		color: "warning",
	},
	SOURCE_NO_PERMISSION: { msg: "This login may not read that file", color: "warning" },
	SOURCE_NOT_FOUND: { msg: "This file is no longer there", color: "warning" },
	SOURCE_BAD_ANSWER: { msg: "Your storage sent an answer that can't be read", color: "warning" },
	SOURCE_ANSWER_TOO_LARGE: {
		msg: "Your storage sent a list too long to read",
		color: "warning",
	},
	SOURCE_REFUSED: { msg: "This address may not be used", color: "warning" },
};

/**
 * Codes that the UI handles without surfacing an alert — either because
 * they represent a user action (cancel) or because they fire a toast via
 * `ERROR_TOASTS` instead. `FETCH_FAILED` still raises the alert (with a
 * friendlier message); everything else unknown also raises it verbatim.
 */
export const ALERT_SUPPRESSED: ReadonlySet<string> = new Set([
	"CANCELLED",
	...Object.keys(ERROR_TOASTS),
]);

/**
 * A reader-facing reason for one failed import. Used where a failure is listed
 * rather than raised, such as the per-file summary after a batch run.
 */
export function importErrorMessage(err: unknown): string {
	if (!(err instanceof Error)) return "Import failed";
	return ERROR_TOASTS[err.message]?.msg ?? "Couldn't import this file";
}

/** Why it failed, without the import's "Nothing was saved" and the advice after it, for flows that save nothing anyway; null for an unknown code. */
export function importErrorReason(code: string): string | null {
	return ERROR_TOASTS[code]?.msg.replace(/\. Nothing was saved\b.*$/, "") ?? null;
}

const URL_ERRORS: Record<string, string> = {
	INVALID_URL: "That doesn't look like a link. Paste the full address, starting with https://.",
	FETCH_FAILED: "Couldn't load this page. Check the link and your connection, then try again.",
	TOO_LARGE: "This page is too large to import. Try the link to a single chapter or article.",
	CLOUDFLARE_CHALLENGE:
		"This site blocked the download. Open the page in your browser, copy its text and use Paste text.",
	NO_CHAPTERS: "No chapters found at this link. Paste the link to the story's main page.",
};

/**
 * What the URL dialog says under its field when an import from a link failed,
 * with what to try next; null for a cancel, which says nothing.
 */
export function urlImportErrorText(err: unknown): string | null {
	const code = err instanceof Error ? err.message : "";
	if (code === "CANCELLED") return null;
	return (
		URL_ERRORS[code] ??
		"Couldn't import this page. Try another link, or copy the text and use Paste text."
	);
}
