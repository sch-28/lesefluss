import { FIRST_CONTENT_REV, MAX_CONTENT_REV, textChangedSince } from "./book-revisions";
import { PICTURE_DELTA_CAPABILITY, PICTURES_CAPABILITY } from "./sync-pictures";
import { SUPPORTED_TOKENIZER_VERSIONS } from "./tokenizer";

/**
 * Request header in which a client lists what it can read, comma-separated.
 * The server withholds every book that needs a capability the client did not
 * list, so a format change never reaches a client that would misread it. A
 * client that sends no header (every release up to 2.2) has none.
 */
export const SYNC_CAPABILITIES_HEADER = "X-Sync-Capabilities";

export type SyncCapability =
	| `tokenizer:v${number}`
	| typeof BOOK_REVISIONS_CAPABILITY
	| typeof BOOK_FORMAT_CAPABILITY
	| typeof PAGE_BOOKS_CAPABILITY
	| typeof PAGE_MARKS_CAPABILITY
	| typeof COLLECTION_ENTRIES_CAPABILITY
	| typeof CONNECTORS_CAPABILITY
	| typeof FOLDER_WATCH_CAPABILITY
	| typeof PAGE_COMMENTS_CAPABILITY
	| typeof CONNECTOR_SHARING_CAPABILITY
	| typeof PLACE_MOVES_CAPABILITY
	| typeof STORAGE_COPIES_CAPABILITY
	| typeof ORIGINAL_FORMATS_V2_CAPABILITY
	| typeof TEXT_ORIGINALS_YIELD_CAPABILITY
	| typeof PICTURE_DELTA_CAPABILITY
	| typeof PICTURES_CAPABILITY
	| typeof HIGHLIGHT_SHARES_CAPABILITY;

/**
 * Reads a book past its first content revision: replaces its text when a newer
 * revision arrives and remaps local anchors through the revision map.
 */
export const BOOK_REVISIONS_CAPABILITY = "book-revisions";

/**
 * Sends and receives a book's `markup`. A client without it gets every book it
 * got before, without markup: markup never withholds a book.
 */
export const BOOK_FORMAT_CAPABILITY = "book-format:v1";

/**
 * Reads a page book (`positionUnit` "page"): its position counts pages, not
 * words. A client without it is never sent one, and one that holds a page book
 * never pushes it to a server without it.
 */
export const PAGE_BOOKS_CAPABILITY = "page-books:v1";

/**
 * Sends and receives marks drawn on a page book's pages over /api/sync/page-marks.
 * Only with `PAGE_BOOKS_CAPABILITY`: a client that cannot read a page book has no
 * page to draw on.
 */
export const PAGE_MARKS_CAPABILITY = "page-marks:v1";

/**
 * Stores and sends `collectionEntries`. A client pushes them only to a server
 * that lists it, so an older server never accepts a push it would drop them from.
 */
export const COLLECTION_ENTRIES_CAPABILITY = "collection-entries:v1";

/**
 * Stores and sends `connectors`. A client pushes them only to a server that
 * lists it, as with collection entries.
 */
export const CONNECTORS_CAPABILITY = "connectors:v1";

/**
 * Stores and sends a collection's storage folder and its watch. A client
 * sends those fields only to a server that lists it.
 */
export const FOLDER_WATCH_CAPABILITY = "folder-watch:v1";

/**
 * Reads a buddy-read comment pinned to a spot on a page (`anchorKind` "page").
 * A client without it is never sent one, not even as a count: it would place
 * the comment as a word range.
 */
export const PAGE_COMMENTS_CAPABILITY = "page-comments:v1";

/**
 * A server that relays connections from one account to a friend's. Only a
 * server lists it: a client asks before offering to share with a friend.
 */
export const CONNECTOR_SHARING_CAPABILITY = "connector-sharing";

/**
 * A server that re-points a book's storage place on a newer `placeUpdatedAt`.
 * Only a server lists it: a client sends the revision, and offers a move that
 * re-points, only to a server that has it.
 */
export const PLACE_MOVES_CAPABILITY = "place-moves";

/**
 * Reads a storage copy: another account's page book whose storage place the
 * pull resolves from its owner's book. A client without it would open that
 * place through its own connection of the same id, so it is never sent one.
 */
export const STORAGE_COPIES_CAPABILITY = "storage-copies";

/**
 * Reads every `originalFormat` in `SYNCED_ORIGINAL_FORMATS` (FB2, DOCX, MOBI
 * and the rest), not only the first ones. Neither side sends another a format
 * it would refuse: the pull sends such a book's `originalFormat` as null, a
 * push leaves the field out.
 */
export const ORIGINAL_FORMATS_V2_CAPABILITY = "original-formats:v2";

/**
 * A server where an original sent unasked gives way when the account needs the
 * room. Only a server lists it: a client sends a text book's original
 * unasked only to a server that has it, as an older one would count it in full.
 */
export const TEXT_ORIGINALS_YIELD_CAPABILITY = "text-originals-yield";

/**
 * A server that shares highlights with friends (social highlight-shares).
 * Only a server lists it: a client stops asking which highlights it shares once
 * a pull found a server without it, so an older server is not asked on every page view.
 */
export const HIGHLIGHT_SHARES_CAPABILITY = "highlight-shares";

/** What this build reads; sent on every sync request. */
export const CLIENT_SYNC_CAPABILITIES: readonly SyncCapability[] = [
	...SUPPORTED_TOKENIZER_VERSIONS.filter((v) => v > 1).map((v) => `tokenizer:v${v}` as const),
	BOOK_REVISIONS_CAPABILITY,
	BOOK_FORMAT_CAPABILITY,
	PAGE_BOOKS_CAPABILITY,
	PAGE_MARKS_CAPABILITY,
	COLLECTION_ENTRIES_CAPABILITY,
	CONNECTORS_CAPABILITY,
	FOLDER_WATCH_CAPABILITY,
	PAGE_COMMENTS_CAPABILITY,
	STORAGE_COPIES_CAPABILITY,
	ORIGINAL_FORMATS_V2_CAPABILITY,
	PICTURES_CAPABILITY,
];

/** What this server's sync understands; sent in every pull answer as `serverCapabilities`. */
export const SERVER_SYNC_CAPABILITIES: readonly SyncCapability[] = [
	...CLIENT_SYNC_CAPABILITIES,
	CONNECTOR_SHARING_CAPABILITY,
	PLACE_MOVES_CAPABILITY,
	TEXT_ORIGINALS_YIELD_CAPABILITY,
	PICTURE_DELTA_CAPABILITY,
	HIGHLIGHT_SHARES_CAPABILITY,
];

/**
 * Whether a pull answer comes from a server that keeps book revisions apart.
 * Servers before 3.0 send no `serverCapabilities` and store a pushed text over
 * the account's, so a client must not sync with them.
 */
export function serverKeepsRevisions(serverCapabilities: readonly string[] | undefined): boolean {
	return serverCapabilities?.includes(BOOK_REVISIONS_CAPABILITY) ?? false;
}

/** Whether a pull answer comes from a server that stores page books as such. */
export function serverTakesPageBooks(serverCapabilities: readonly string[] | undefined): boolean {
	return serverCapabilities?.includes(PAGE_BOOKS_CAPABILITY) ?? false;
}

/** Whether a client or a server, by the capabilities it lists, syncs page marks. */
export function takesPageMarks(capabilities: Iterable<string> | undefined): boolean {
	const caps = new Set(capabilities ?? []);
	return caps.has(PAGE_MARKS_CAPABILITY) && caps.has(PAGE_BOOKS_CAPABILITY);
}

export function serverTakesCollectionEntries(
	serverCapabilities: readonly string[] | undefined,
): boolean {
	return serverCapabilities?.includes(COLLECTION_ENTRIES_CAPABILITY) ?? false;
}

export function serverTakesConnectors(serverCapabilities: readonly string[] | undefined): boolean {
	return serverCapabilities?.includes(CONNECTORS_CAPABILITY) ?? false;
}

export function serverTakesFolderWatch(serverCapabilities: readonly string[] | undefined): boolean {
	return serverCapabilities?.includes(FOLDER_WATCH_CAPABILITY) ?? false;
}

export function serverReadsAllOriginalFormats(
	serverCapabilities: readonly string[] | undefined,
): boolean {
	return serverCapabilities?.includes(ORIGINAL_FORMATS_V2_CAPABILITY) ?? false;
}

export function serverSharesConnectors(serverCapabilities: readonly string[] | undefined): boolean {
	return serverCapabilities?.includes(CONNECTOR_SHARING_CAPABILITY) ?? false;
}

export function serverSharesHighlights(serverCapabilities: readonly string[] | undefined): boolean {
	return serverCapabilities?.includes(HIGHLIGHT_SHARES_CAPABILITY) ?? false;
}

export function serverMovesPlaces(serverCapabilities: readonly string[] | undefined): boolean {
	return serverCapabilities?.includes(PLACE_MOVES_CAPABILITY) ?? false;
}

export function serverYieldsTextOriginals(
	serverCapabilities: readonly string[] | undefined,
): boolean {
	return serverCapabilities?.includes(TEXT_ORIGINALS_YIELD_CAPABILITY) ?? false;
}

const MAX_HEADER_CHARS = 2000;
const CAPABILITY_PATTERN = /^[a-z0-9-]+(:[a-z0-9.-]+)?$/;

/** The capabilities a request's header lists. Absent, oversized or malformed entries count as none. */
export function parseSyncCapabilities(header: string | null | undefined): ReadonlySet<string> {
	if (!header || header.length > MAX_HEADER_CHARS) return new Set();
	const caps = new Set<string>();
	for (const raw of header.split(",")) {
		const cap = raw.trim().toLowerCase();
		if (CAPABILITY_PATTERN.test(cap)) caps.add(cap);
	}
	return caps;
}

/**
 * `textRev` is the latest revision at which the text changed. Without it the
 * book counts as changed at `contentRev`, so an unknown history is withheld.
 */
type GatedBook = {
	tokenizerVersion?: number | null;
	contentRev?: number | null;
	textRev?: number | null;
	positionUnit?: string | null;
};

/**
 * Who receives the book: `hasStoragePlace` is whether the pull resolves a
 * storage place for this viewer from the origin owner's book.
 */
export type BookViewContext = {
	viewerId: string;
	originUserId: string;
	hasStoragePlace: boolean;
};

/**
 * What a client must be able to read to receive this book. A revision that
 * keeps the text (an identity revision) needs no capability: a client at the
 * first revision reads the same words. The `view` says whether it reaches
 * this viewer as a storage copy.
 */
export function requiredSyncCapabilities(book: GatedBook, view: BookViewContext): string[] {
	const required: string[] = [];
	const version = book.tokenizerVersion ?? 1;
	if (version > 1) required.push(`tokenizer:v${version}`);
	if (textChangedSince(book.textRev ?? book.contentRev ?? FIRST_CONTENT_REV, FIRST_CONTENT_REV)) {
		required.push(BOOK_REVISIONS_CAPABILITY);
	}
	if (book.positionUnit === "page") required.push(PAGE_BOOKS_CAPABILITY);
	if (view.originUserId !== view.viewerId && view.hasStoragePlace) {
		required.push(STORAGE_COPIES_CAPABILITY);
	}
	return required;
}

export function canReceiveBook(
	book: GatedBook,
	capabilities: ReadonlySet<string>,
	view: BookViewContext,
): boolean {
	return requiredSyncCapabilities(book, view).every((cap) => capabilities.has(cap));
}

export function formatSyncCapabilities(caps: readonly string[] = CLIENT_SYNC_CAPABILITIES): string {
	return caps.join(",");
}

/**
 * Request header of a pull, beside `X-Sync-Have`: `bookId@rev:hash` for each
 * listed book the client holds past the first revision, `hash` the first
 * `HAVE_REV_HASH_CHARS` of its `revisionContentHash`; every other listed book
 * it holds at the first. A client with `BOOK_REVISIONS_CAPABILITY` is sent the
 * text of a later revision, with the maps that lead to it. Builds before the
 * hash send `bookId@rev`, which the server takes on trust. A book named in
 * `statedAtFirst` is listed at the first revision too, with its hash: the
 * client may hold another text there than the account, and the server then
 * sends the account's.
 */
export const SYNC_HAVE_REVS_HEADER = "X-Sync-Have-Revs";

export const HAVE_REV_HASH_CHARS = 8;

export type HaveRev = { rev: number; hash: string | null };

export function formatHaveRevs(
	books: readonly { id: string; contentRev: number; contentHash?: string | null }[],
	statedAtFirst?: ReadonlySet<string>,
): string {
	return books
		.filter(
			(b) =>
				b.contentRev > FIRST_CONTENT_REV ||
				(b.contentRev === FIRST_CONTENT_REV && !!b.contentHash && !!statedAtFirst?.has(b.id)),
		)
		.map((b) => {
			const hash = b.contentHash?.slice(0, HAVE_REV_HASH_CHARS);
			return hash ? `${b.id}@${b.contentRev}:${hash}` : `${b.id}@${b.contentRev}`;
		})
		.join(",");
}

const HAVE_REV_PATTERN = /^([^@,\s]+)@(\d{1,5})(?::([0-9a-f]{8,64}))?$/;

/** The revision per book a `SYNC_HAVE_REVS_HEADER` states; malformed entries count as none. */
export function parseHaveRevs(header: string | null | undefined): Map<string, HaveRev> {
	const revs = new Map<string, HaveRev>();
	if (!header) return revs;
	for (const raw of header.split(",")) {
		const match = HAVE_REV_PATTERN.exec(raw.trim());
		if (!match) continue;
		const rev = Number(match[2]);
		// The first revision means something only with a hash: another text than the account's.
		const named = rev > FIRST_CONTENT_REV || (rev === FIRST_CONTENT_REV && match[3] !== undefined);
		if (named && rev <= MAX_CONTENT_REV) {
			revs.set(match[1] as string, { rev, hash: match[3] ?? null });
		}
	}
	return revs;
}
