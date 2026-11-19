import { FIRST_CONTENT_REV } from "./book-revisions";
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
export const CLIENT_SYNC_CAPABILITIES: readonly SyncCapability[] =
	SUPPORTED_TOKENIZER_VERSIONS.filter((v) => v > 1).map((v) => `tokenizer:v${v}` as const);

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

type GatedBook = { tokenizerVersion?: number | null; contentRev?: number | null };

/** What a client must be able to read to receive this book. */
export function requiredSyncCapabilities(book: GatedBook): string[] {
	const required: string[] = [];
	const version = book.tokenizerVersion ?? 1;
	if (version > 1) required.push(`tokenizer:v${version}`);
	if ((book.contentRev ?? FIRST_CONTENT_REV) > FIRST_CONTENT_REV) {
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
