import type { BookPayload } from "@lesefluss/book-import";
import type { BookStatus } from "@lesefluss/core";
import type { ImportSlot } from "../db/queries/collections";

export type { BookPayload, Chapter, RawInput } from "@lesefluss/book-import";

/** Caller-supplied metadata merged into the final `Book` row by `commitBook`. */
export type ImportExtras = {
	source?: string | null;
	catalogId?: string | null;
	sourceUrl?: string | null;
	/** A book from the user's own storage: the connection and the file's path inside it. */
	sourceConnectorId?: string;
	sourcePath?: string;
	/** The file's bytes, where the storage lists them exactly. */
	sourceSize?: number;
	/** BCP 47 tag from the originating service, verbatim. */
	language?: string | null;
};

/** Reader's corrections from the Add book page. */
export type ImportOverrides = {
	title: string;
	author: string | null;
	description: string | null;
	language: string | null;
	status: BookStatus | null;
	rating: number | null;
	review: string | null;
	tags: string | null;
};

/**
 * Where the reader put the book on the Add book page. `detected` keeps the
 * series the file names, so the reconcile after commit joins or forms it; any
 * other choice also keeps the book out of that series for good.
 */
export type ImportSeriesChoice =
	| { kind: "detected"; index: number | null }
	| { kind: "collection"; collectionId: string; index: number | null }
	| { kind: "new"; name: string; index: number | null }
	| { kind: "none" };

/** A page file already copied into the originals store before its parse; the row records it on insert. */
export type StoredOriginal = {
	filePath: string;
	sha256: string;
	format: string;
	/** The picked file's hash when the stored one was converted from it (a CBR); else `sha256`. */
	sourceSha256?: string;
};

/**
 * A parsed book that has not been written yet.
 *
 * Holds the full text and, for formats worth keeping, the original file bytes,
 * so it must not outlive the confirm step: whoever stages one is responsible for
 * dropping it on commit or cancel.
 */
export type StagedImport = {
	payload: BookPayload;
	extras: ImportExtras;
	/**
	 * Released when the entry leaves the queue, committed or discarded. A share
	 * arrives as a copy in the OS cache directory, and deleting that copy when
	 * the PARSE finished would strand the reader: the app can be killed while the
	 * Add book page is open, and then neither the book nor the shared file exists.
	 */
	cleanup?: () => void;
	/** The collection the import was started from; the book joins it on commit or attach. */
	targetCollectionId?: string;
	/** The empty place of that collection the import was started from; the book takes it. */
	targetSlot?: ImportSlot;
	/** Held until `cleanup`, which drops it again unless a book row names it by then. */
	stored?: StoredOriginal;
	/** The browser did not grant persistent storage, so it may delete stored files. */
	mayBeCleared?: boolean;
};
