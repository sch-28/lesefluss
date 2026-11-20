import { FIRST_CONTENT_REV, MAX_CONTENT_REV } from "./book-revisions";
import { SUPPORTED_TOKENIZER_VERSIONS } from "./tokenizer";

/**
 * Request header in which a client lists what it can read, comma-separated.
 * The server withholds every book that needs a capability the client did not
 * list, so a format change never reaches a client that would misread it. A
 * client that sends no header (every release up to 2.2) has none.
 */
export const SYNC_CAPABILITIES_HEADER = "X-Sync-Capabilities";

export type SyncCapability = `tokenizer:v${number}` | typeof BOOK_REVISIONS_CAPABILITY;

/**
 * Reads a book past its first content revision: replaces its text when a newer
 * revision arrives and remaps local anchors through the revision map.
 */
export const BOOK_REVISIONS_CAPABILITY = "book-revisions";

/** What this build reads; sent on every sync request. */
export const CLIENT_SYNC_CAPABILITIES: readonly SyncCapability[] = [
	...SUPPORTED_TOKENIZER_VERSIONS.filter((v) => v > 1).map((v) => `tokenizer:v${v}` as const),
	BOOK_REVISIONS_CAPABILITY,
];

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
};

/**
 * What a client must be able to read to receive this book. A revision that
 * keeps the text (an identity revision) needs no capability: a client at the
 * first revision reads the same words.
 */
export function requiredSyncCapabilities(book: GatedBook): string[] {
	const required: string[] = [];
	const version = book.tokenizerVersion ?? 1;
	if (version > 1) required.push(`tokenizer:v${version}`);
	if ((book.textRev ?? book.contentRev ?? FIRST_CONTENT_REV) > FIRST_CONTENT_REV) {
		required.push(BOOK_REVISIONS_CAPABILITY);
	}
	return required;
}

export function canReceiveBook(book: GatedBook, capabilities: ReadonlySet<string>): boolean {
	return requiredSyncCapabilities(book).every((cap) => capabilities.has(cap));
}

export function formatSyncCapabilities(caps: readonly string[] = CLIENT_SYNC_CAPABILITIES): string {
	return caps.join(",");
}

/**
 * Request header of a pull, beside `X-Sync-Have`: `bookId@rev` for each listed
 * book the client holds past the first revision; every other listed book it
 * holds at the first. A client with `BOOK_REVISIONS_CAPABILITY` is sent the
 * text of a later revision, with the maps that lead to it.
 */
export const SYNC_HAVE_REVS_HEADER = "X-Sync-Have-Revs";

export function formatHaveRevs(books: readonly { id: string; contentRev: number }[]): string {
	return books
		.filter((b) => b.contentRev > FIRST_CONTENT_REV)
		.map((b) => `${b.id}@${b.contentRev}`)
		.join(",");
}

const HAVE_REV_PATTERN = /^([^@,\s]+)@(\d{1,5})$/;

/** The revision per book a `SYNC_HAVE_REVS_HEADER` states; malformed entries count as none. */
export function parseHaveRevs(header: string | null | undefined): Map<string, number> {
	const revs = new Map<string, number>();
	if (!header) return revs;
	for (const raw of header.split(",")) {
		const match = HAVE_REV_PATTERN.exec(raw.trim());
		if (!match) continue;
		const rev = Number(match[2]);
		if (rev > FIRST_CONTENT_REV && rev <= MAX_CONTENT_REV) revs.set(match[1] as string, rev);
	}
	return revs;
}
