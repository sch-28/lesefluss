import { declaresDoctypeOrEntity, nestsTooDeepOrUnclosed } from "@lesefluss/book-import";
import { BOOK_SOURCE_PATH_MAX } from "@lesefluss/core";
import {
	type BytesAnswer,
	type BytesRequest,
	ConnectorHttpError,
	type DownloadedFile,
	type HashAnswer,
	type HashRequest,
} from "./connector-http";

/**
 * Why a listing or a download from the user's own storage failed. Thrown as
 * `Error(code)`, so the import's error table names them like any other.
 */
export type SourceErrorCode =
	| "SOURCE_NOT_SET_UP"
	| "SOURCE_UNREACHABLE"
	| "SOURCE_LOGIN_NEEDED"
	| "SOURCE_LOGIN_REJECTED"
	| "SOURCE_NO_PERMISSION"
	| "SOURCE_NOT_FOUND"
	| "SOURCE_BAD_ANSWER"
	| "SOURCE_ANSWER_TOO_LARGE"
	| "SOURCE_NO_RANGES"
	| "SOURCE_REFUSED";

export const sourceError = (code: SourceErrorCode) => new Error(code);

/** What a transport failure means to the reader: never sent, or no answer. */
export function sourceErrorOf(err: unknown): Error {
	if (err instanceof ConnectorHttpError) {
		return sourceError(
			err.kind === "network" || err.kind === "cors" ? "SOURCE_UNREACHABLE" : "SOURCE_REFUSED",
		);
	}
	return err instanceof Error ? err : sourceError("SOURCE_UNREACHABLE");
}

export type StorageFolder = {
	kind: "folder";
	/** Stable within one listing, for React keys and selection. */
	key: string;
	name: string;
	/** Opaque to the browser; handed back to `list`. */
	location: string;
	/** The entries a catalog says the folder holds, when it says. */
	count?: number;
};

export type StorageFile = {
	kind: "file";
	key: string;
	name: string;
	/** Bytes, when the listing says; checked against the import limits again before the download. */
	size: number | null;
	mimeType?: string;
	/** What the book records as `sourcePath`: an S3 key, or an OPDS entry id and file path. */
	sourcePath: string;
	/** Set when the file cannot be imported, with the reason a reader sees. */
	unavailable?: string;
	/** Source-specific: how to fetch it. */
	href: string;
};

export type StorageEntry = StorageFolder | StorageFile;

export type StoragePage = {
	title: string;
	entries: StorageEntry[];
	/** Hand back to `list` for the next page; null on the last one. */
	cursor: string | null;
};

/**
 * What a folder holds at any depth: all its bytes, and the books among its
 * files that import here. `more` when the count stopped at the listing's cap.
 */
export type FolderStats = { bytes: number; books: number; more: boolean };

export type DownloadOptions = {
	maxBytes: number;
	signal?: AbortSignal;
	onBytes?: (bytes: number) => void;
};

/** One connection, browsed and read the same way whether it is S3 or an OPDS catalog. */
export type StorageSource = {
	connectorId: string;
	kind: "s3" | "opds";
	/** Where browsing starts. */
	root: string;
	/** A bucket lists by key, so its files are put in name order; a catalog's own order is kept. */
	sortsByName: boolean;
	list(location: string, cursor?: string | null): Promise<StoragePage>;
	/** Size and book count of a folder, for a source that can list it whole (S3). */
	folderStats?(location: string, signal?: AbortSignal): Promise<FolderStats>;
	/** Null when this source has no search. */
	searchLocation(query: string): Promise<string | null>;
	/** The file's size when the listing did not say; null when the server will not say either. */
	sizeOf(file: StorageFile): Promise<number | null>;
	download(file: StorageFile, options: DownloadOptions): Promise<DownloadedFile>;
	/** The file a book's `sourcePath` names, or null when that path cannot be read back here. */
	fileAt(sourcePath: string, name: string): StorageFile | null;
	/**
	 * A folder's place inside the connection, fit to sync (no address, nothing
	 * that unlocks it), or null for the connection's own top or a place that
	 * cannot be kept. `folderAt` turns it back into a location for `list`.
	 */
	folderPath(location: string): string | null;
	folderAt(path: string): string | null;
	/** Bytes of a file at `href`: a 200 or 206 answer as sent, else its reason thrown. */
	readBytes(href: string, options: ReadBytesOptions): Promise<BytesAnswer>;
	/**
	 * The sha256 of the whole file at `href` of `total` bytes, hashed where it
	 * is read: a 200 or 206 answer as sent, else its reason thrown. Absent where
	 * the page would have to hash the bytes itself.
	 */
	hashFile?(href: string, options: HashFileOptions): Promise<HashAnswer>;
	/** The file's pages one by one, when the source serves them so (OPDS-PSE); else absent or null. */
	pageStream?(sourcePath: string): PageStream | null;
};

/**
 * Pages served one by one. `count` is the source's word, so a page past it, or
 * past the book's own count, is never asked for. `readPage` rejects an answer
 * past the import limits or that is not a picture.
 */
export type PageStream = {
	count: number;
	readPage(index: number, signal?: AbortSignal): Promise<Uint8Array>;
};

export type ReadBytesOptions = Pick<BytesRequest, "range" | "maxBytes" | "signal">;

export type HashFileOptions = Pick<HashRequest, "total" | "signal" | "onBytes">;

/** The sync schema refuses an address or an overlong path, and one refused row would fail the whole push. */
export function syncablePath(path: string): string | null {
	return path && !path.includes("://") && path.length <= BOOK_SOURCE_PATH_MAX ? path : null;
}

/**
 * The part of a source path that names the file: a catalog's page stream
 * rides along in it (`#pse=`) and may change without the file changing.
 */
export function sourceIdentityOf(path: string): string {
	return path.replace(/#pse=[^#]*$/, "");
}

/** Listings past these sizes are cut, never read on. */
export const MAX_ENTRIES_PER_PAGE = 1000;
export const MAX_PAGES = 50;
const MAX_XML_DEPTH = 32;

/**
 * Parse an XML answer from the user's server: no DOCTYPE or ENTITY, a bounded
 * nesting depth, no cut-off body, the expected root.
 */
export function parseUntrustedXml(body: string, truncated: boolean, rootName: string): Document {
	if (truncated) throw sourceError("SOURCE_ANSWER_TOO_LARGE");
	if (declaresDoctypeOrEntity(body) || nestsTooDeepOrUnclosed(body, MAX_XML_DEPTH)) {
		throw sourceError("SOURCE_BAD_ANSWER");
	}
	let doc: Document;
	try {
		doc = new DOMParser().parseFromString(body, "application/xml");
	} catch {
		throw sourceError("SOURCE_BAD_ANSWER");
	}
	const root = doc.documentElement;
	if (!root || root.localName !== rootName || doc.getElementsByTagName("parsererror").length) {
		throw sourceError("SOURCE_BAD_ANSWER");
	}
	return doc;
}

export function childrenNamed(parent: Element, name: string): Element[] {
	return Array.from(parent.children).filter((child) => child.localName === name);
}

export function childText(parent: Element, name: string): string | null {
	return childrenNamed(parent, name)[0]?.textContent ?? null;
}

/** "Vol 10" after "Vol 9", case ignored. */
export const naturalOrder = (a: string, b: string) =>
	a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
