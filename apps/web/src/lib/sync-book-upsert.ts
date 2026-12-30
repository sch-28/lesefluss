import {
	CHAPTER_TOKENIZER_VERSION,
	FIRST_CONTENT_REV,
	isLegacyFinishedPosition,
	REAL_SITTING_MS,
	type SyncBook,
	type SyncPushStamps,
	type SyncReadingSession,
} from "@lesefluss/core";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { PgUpdateSetSource } from "drizzle-orm/pg-core";
import type { Tx } from "~/db";
import { syncBooks } from "~/db/schema";
import { storableLinkRanges } from "./link-ranges";
import type { BookOrigin } from "./origin";
import { feedBookColumns, loadFeedBookStates, recordFeedEvents } from "./social/feed";
import type { FeedBookState } from "./social/feed-transitions";

/**
 * One pushed book as a `sync_books` row. The origin is never the client's to
 * say: a row with a copy record keeps that origin, anything else is its own.
 * On conflict neither upsert set touches the origin columns. `textRev` is the
 * server's verdict (`admitContentRevisions`); without one the text counts as
 * changed at the pushed revision.
 */
export function bookInsertValues(
	userId: string,
	book: SyncBook,
	origin?: BookOrigin,
	textRev?: number,
) {
	const now = Date.now();
	// A content-less entry keeps a revision only where `admitContentRevisions`
	// found it names the stored text; it then counts for that text's columns.
	const contentRev = insertedContentRev(book);
	return {
		userId,
		bookId: book.bookId,
		originUserId: origin?.originUserId ?? userId,
		originBookId: origin?.originBookId ?? book.bookId,
		title: book.title,
		author: book.author,
		fileSize: book.fileSize,
		wordCount: book.wordCount,
		wordPosition: book.wordPosition,
		// Tombstoned books shouldn't carry content; null defensively.
		// Chapter rows (seriesId set) are re-derivable from upstream — never store body
		// content for them server-side, even if an old client still pushes it.
		content: book.deleted || book.seriesId ? null : (book.content ?? null),
		coverImage: book.deleted || book.seriesId ? null : (book.coverImage ?? null),
		chapters: book.deleted || book.seriesId ? null : (book.chapters ?? null),
		// Link ranges count words of the pushed text, so they land only with it.
		linkRanges:
			book.deleted || book.seriesId || book.content == null
				? null
				: storableLinkRanges(book.linkRanges),
		// Checked by `admitMarkup`; Postgres parses it instead of a JSON round trip here.
		markup:
			book.deleted || book.seriesId || book.content == null || book.markup == null
				? null
				: sql`${book.markup}::jsonb`,
		tokenizerVersion: book.seriesId ? CHAPTER_TOKENIZER_VERSION : (book.tokenizerVersion ?? 1),
		contentRev,
		textRev: Math.min(textRev ?? contentRev, contentRev),
		source: book.source ?? null,
		catalogId: book.catalogId ?? null,
		sourceUrl: book.sourceUrl ?? null,
		...pushedStoragePlace(userId, book, origin),
		finishedAt: pushedFinishedAt(book, now),
		finishedUpdatedAt: book.finishedUpdatedAt
			? new Date(Math.min(book.finishedUpdatedAt, now))
			: null,
		firstSittingAt: book.firstSittingAt != null ? new Date(book.firstSittingAt) : null,
		addedAt: book.addedAt != null ? new Date(book.addedAt) : null,
		seriesId: book.seriesId ?? null,
		chapterIndex: book.chapterIndex ?? null,
		chapterSourceUrl: book.chapterSourceUrl ?? null,
		chapterStatus: book.chapterStatus ?? "fetched",
		// A tombstone carries no reader-written text, same rule as content above.
		description: book.deleted ? null : (book.description ?? null),
		language: book.deleted ? null : (book.language ?? null),
		status: book.deleted ? null : (book.status ?? null),
		rating: book.deleted ? null : (book.rating ?? null),
		review: book.deleted ? null : (book.review ?? null),
		tags: book.deleted ? null : (book.tags ?? null),
		hideFromProfile: book.deleted ? false : (book.hideFromProfile ?? false),
		seriesName: book.deleted ? null : (book.seriesName ?? null),
		seriesIndex: book.deleted ? null : (book.seriesIndex ?? null),
		seriesVolume: book.deleted ? null : (book.seriesVolume ?? null),
		deleted: book.deleted,
		// A client clock running ahead would otherwise win every later merge.
		updatedAt: new Date(Math.min(book.updatedAt, now)),
		// A client that pre-dates the column sends nothing; falling back to the row
		// revision keeps the merge below a plain comparison.
		metadataUpdatedAt: new Date(Math.min(book.metadataUpdatedAt ?? book.updatedAt, now)),
		seriesUpdatedAt:
			book.seriesUpdatedAt != null ? new Date(Math.min(book.seriesUpdatedAt, now)) : null,
		positionUnit: book.positionUnit ?? "word",
		sourceSha256: book.sourceSha256 ?? null,
		originalFormat: book.originalFormat ?? null,
		pageOptions: book.deleted ? null : (book.pageOptions ?? null),
		pageOptionsUpdatedAt:
			book.pageOptionsUpdatedAt != null ? new Date(Math.min(book.pageOptionsUpdatedAt, now)) : null,
		customCover: book.deleted ? null : (book.customCover ?? null),
		customCoverUpdatedAt:
			book.customCoverUpdatedAt != null ? new Date(Math.min(book.customCoverUpdatedAt, now)) : null,
	};
}

/**
 * A copy never stores a storage place: a member's push could otherwise point
 * her copy at any path of a connection she holds under the owner's id.
 */
function pushedStoragePlace(userId: string, book: SyncBook, origin?: BookOrigin) {
	if (origin && origin.originUserId !== userId) {
		return { sourceConnectorId: null, sourcePath: null, placeUpdatedAt: null };
	}
	const placeUpdatedAt =
		book.placeUpdatedAt != null ? new Date(Math.min(book.placeUpdatedAt, Date.now())) : null;
	if (!book.sourceConnectorId || !book.sourcePath) {
		return { sourceConnectorId: null, sourcePath: null, placeUpdatedAt };
	}
	return { sourceConnectorId: book.sourceConnectorId, sourcePath: book.sourcePath, placeUpdatedAt };
}

/**
 * The pushed finish, within when it can have happened: not after now, not before
 * the book entered the library. A client that pre-dates the stored finish
 * (no `finishedUpdatedAt`) still finishes its books by position, so the server
 * applies that legacy rule for it.
 */
function pushedFinishedAt(book: SyncBook, now: number): Date | null {
	const isLegacyClient = book.finishedUpdatedAt === undefined;
	const at =
		book.finishedAt ??
		(isLegacyClient &&
		!book.deleted &&
		isLegacyFinishedPosition(book.wordPosition, book.wordCount ?? 0, book.positionUnit ?? "word")
			? now
			: null);
	if (at == null) return null;
	return new Date(Math.min(Math.max(at, book.addedAt ?? 0), now));
}

/** Conflict target for the books upsert. */
export const bookUpsertTarget = [syncBooks.userId, syncBooks.bookId];

/** Reader-editable columns, absent from any payload built by a client that
 *  pre-dates them. See `claimsMetadata`. */
const METADATA_FIELDS = [
	"description",
	"language",
	"status",
	"rating",
	"review",
	"tags",
] as const satisfies readonly (keyof SyncBook)[];

/**
 * Whether this payload says anything at all about the reader-editable columns.
 *
 * `bookInsertValues` has to collapse `undefined` to `null` to build a row, which
 * destroys the distinction the schema draws between "this client has no such
 * column" and "the reader cleared the value". Callers must therefore ask here
 * BEFORE building the row, and route a book that claims nothing through
 * `bookUpsertSetPreservingMetadata` so the server keeps its own copy.
 */
export function claimsMetadata(book: SyncBook): boolean {
	return METADATA_FIELDS.some((field) => book[field] !== undefined);
}

/** Whether the payload says anything about the hide-from-profile flag. Deliberately
 *  separate from `claimsMetadata`: a client that knows `status` but not this flag
 *  claims metadata without claiming the flag, and must not clear it. */
export function claimsHideFlag(book: SyncBook): boolean {
	return book.hideFromProfile !== undefined;
}

/** Whether the payload says anything about the book-level series. Separate from
 *  `claimsMetadata` because the series merges on its own revision: a client that
 *  pre-dates the fields must leave a stored series untouched. */
export function claimsSeries(book: SyncBook): boolean {
	return (
		book.seriesName !== undefined ||
		book.seriesIndex !== undefined ||
		book.seriesUpdatedAt !== undefined
	);
}

const CLEARS_CONTENT = "sync_books.deleted OR excluded.deleted OR excluded.series_id IS NOT NULL";

/** A page book has no text, whatever entry is pushed for it. */
const IS_PAGE_ROW = "sync_books.position_unit = 'page'";

/**
 * The unit the row counts in once the push lands. "page" is sticky. A word
 * row turns into a page book only while it holds no text: a page book pushed
 * before the unit synced was stored as words, and nothing else may be.
 */
const UNIT_AFTER_PUSH =
	"CASE WHEN sync_books.position_unit = 'page' THEN 'page' WHEN excluded.position_unit = 'page' AND COALESCE(sync_books.content, '') = '' AND sync_books.series_id IS NULL THEN 'page' ELSE 'word' END";

/** A position counted in another unit than the row's is never taken, in either direction. */
const SAME_UNIT = `excluded.position_unit = (${UNIT_AFTER_PUSH})`;
const CONTENT_REV_NOT_OLDER = "excluded.content_rev >= sync_books.content_rev";

const PAGE_OPTIONS_NEWER =
	"excluded.page_options_updated_at IS NOT NULL AND (sync_books.page_options_updated_at IS NULL OR excluded.page_options_updated_at > sync_books.page_options_updated_at)";

const CUSTOM_COVER_NEWER =
	"excluded.custom_cover_updated_at IS NOT NULL AND (sync_books.custom_cover_updated_at IS NULL OR excluded.custom_cover_updated_at > sync_books.custom_cover_updated_at)";

/** A client that pre-dates place moves sends no revision, so it can only fill a missing place. */
const PLACE_NEWER =
	"excluded.place_updated_at IS NOT NULL AND (sync_books.place_updated_at IS NULL OR excluded.place_updated_at > sync_books.place_updated_at)";
const NEVER_MOVED = "sync_books.place_updated_at IS NULL";
const IS_COPY_ROW = "sync_books.origin_user_id <> sync_books.user_id";

const FINISH_REVISION_NEWER =
	"COALESCE(excluded.finished_updated_at, 'epoch'::timestamp) > COALESCE(sync_books.finished_updated_at, 'epoch'::timestamp)";
const FINISH_REVISION_EQUAL =
	"COALESCE(excluded.finished_updated_at, 'epoch'::timestamp) = COALESCE(sync_books.finished_updated_at, 'epoch'::timestamp)";

const SERIES_REVISION_NEWER =
	"COALESCE(excluded.series_updated_at, 'epoch'::timestamp) > COALESCE(sync_books.series_updated_at, 'epoch'::timestamp)";

/** Whether the payload carries the series volume: a client that pre-dates it
 *  still claims the series, and must not clear a stored volume with it. */
export function claimsSeriesVolume(book: SyncBook): boolean {
	return book.seriesVolume !== undefined;
}

/** The series columns' merge: cleared with the tombstone, otherwise revision-gated
 *  (strict `>`, like metadata) when claimed, kept when not. */
function seriesSet(claimed: boolean, claimsVolume: boolean): PgUpdateSetSource<typeof syncBooks> {
	const column = (name: "series_name" | "series_index" | "series_volume", isClaimed = claimed) =>
		sql.raw(
			isClaimed
				? `CASE WHEN sync_books.deleted OR excluded.deleted THEN NULL WHEN ${SERIES_REVISION_NEWER} THEN excluded.${name} ELSE sync_books.${name} END`
				: `CASE WHEN sync_books.deleted OR excluded.deleted THEN NULL ELSE sync_books.${name} END`,
		);
	return {
		seriesName: column("series_name"),
		seriesIndex: column("series_index"),
		seriesVolume: column("series_volume", claimed && claimsVolume),
		// GREATEST skips NULLs, so a row without a revision takes the pushed one.
		seriesUpdatedAt: sql.raw(
			claimed
				? "GREATEST(excluded.series_updated_at, sync_books.series_updated_at)"
				: "sync_books.series_updated_at",
		),
	};
}

const METADATA_REVISION_NEWER =
	"COALESCE(excluded.metadata_updated_at, excluded.updated_at) > COALESCE(sync_books.metadata_updated_at, sync_books.updated_at)";

/** The hide flag's merge: cleared with the tombstone, otherwise revision-gated when claimed, kept when not. */
function hideFlagSet(claimed: boolean) {
	return sql.raw(
		claimed
			? `CASE WHEN sync_books.deleted OR excluded.deleted THEN false WHEN ${METADATA_REVISION_NEWER} THEN excluded.hide_from_profile ELSE sync_books.hide_from_profile END`
			: "CASE WHEN sync_books.deleted OR excluded.deleted THEN false ELSE sync_books.hide_from_profile END",
	);
}

/** The merge rules a pushed book gets, from what its payload claims. */
export function bookUpsertSetFor(book: SyncBook): PgUpdateSetSource<typeof syncBooks> {
	return {
		...(claimsMetadata(book) ? bookUpsertSet : bookUpsertSetPreservingMetadata),
		hideFromProfile: hideFlagSet(claimsHideFlag(book)),
		...seriesSet(claimsSeries(book), claimsSeriesVolume(book)),
	};
}

/** Groups a push so every book in a group shares one `bookUpsertSetFor`. */
export function groupBooksByMergeRules(books: SyncBook[]): SyncBook[][] {
	const groups = new Map<string, SyncBook[]>();
	for (const book of books) {
		const key = `${claimsMetadata(book)}:${claimsHideFlag(book)}:${claimsSeries(book)}:${claimsSeriesVolume(book)}`;
		const group = groups.get(key) ?? [];
		group.push(book);
		groups.set(key, group);
	}
	return [...groups.values()];
}

/**
 * Columns this file merges by revision. A closed union rather than `string`
 * because the SQL below is assembled by interpolation, which a column name
 * cannot avoid (identifiers do not bind as parameters). Nothing caller-supplied
 * may ever reach it.
 */
type MergeableColumn =
	| "title"
	| "author"
	| "word_position"
	| "chapter_status"
	| "description"
	| "language"
	| "status"
	| "rating"
	| "review"
	| "tags";

/**
 * `excluded` wins only if its revision is newer.
 *
 * Which revision depends on the column. `updated_at` is the reading position's,
 * and every released client reads it that way. The reader-editable columns have
 * their own, `metadata_updated_at`, COALESCEd to the row revision for rows last
 * written before that column existed.
 *
 * Metadata uses a STRICT `>`: a client that pre-dates those columns carries the
 * value this row was seeded to, which ties exactly, and `>=` would let that
 * stale push erase an edit made elsewhere.
 */
function lastWriteWins(column: MergeableColumn, operator: ">" | ">=" = ">", guard?: string) {
	const revision = METADATA_FIELDS.some((field) => toColumn(field) === column)
		? "COALESCE(%s.metadata_updated_at, %s.updated_at)"
		: "%s.updated_at";
	const incoming = revision.replaceAll("%s", "excluded");
	const stored = revision.replaceAll("%s", "sync_books");
	const wins = guard
		? `${guard} AND ${incoming} ${operator} ${stored}`
		: `${incoming} ${operator} ${stored}`;
	return sql.raw(`CASE WHEN ${wins} THEN excluded.${column} ELSE sync_books.${column} END`);
}

/** camelCase payload field to its snake_case column. */
function toColumn(field: string): string {
	return field.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
}

/**
 * Merge rules for a pushed book that already exists server-side, minus the
 * reader-editable columns. Use for a payload that does not claim them
 * (`claimsMetadata` is false), so the server's values survive a push from a
 * client build that has never heard of them.
 */
export const bookUpsertSetPreservingMetadata: PgUpdateSetSource<typeof syncBooks> = {
	title: lastWriteWins("title"),
	author: lastWriteWins("author"),
	// Size and count describe the text, so a push from an older revision keeps the stored ones.
	fileSize: sql.raw(
		`CASE WHEN ${CONTENT_REV_NOT_OLDER} THEN COALESCE(excluded.file_size, sync_books.file_size) ELSE sync_books.file_size END`,
	),
	// A client that has not counted the book yet pushes null; the count comes
	// from the text, so a known one stays until a push brings a new count.
	wordCount: sql.raw(
		`CASE WHEN ${SAME_UNIT} AND ${CONTENT_REV_NOT_OLDER} THEN COALESCE(excluded.word_count, sync_books.word_count) ELSE sync_books.word_count END`,
	),
	// `updated_at` is the position's revision, which is what every released
	// client takes it to mean, so the position gate is unchanged from before the
	// metadata columns existed.
	wordPosition: lastWriteWins("word_position", ">=", SAME_UNIT),
	positionUnit: sql.raw(UNIT_AFTER_PUSH),
	// Fixed facts about the imported file: the first one known stays.
	sourceSha256: sql`COALESCE(sync_books.source_sha256, excluded.source_sha256)`,
	originalFormat: sql`COALESCE(sync_books.original_format, excluded.original_format)`,
	// Their own revision; a client without the field sends none and keeps the stored ones.
	pageOptions: sql.raw(
		`CASE WHEN sync_books.deleted OR excluded.deleted THEN NULL WHEN ${PAGE_OPTIONS_NEWER} THEN excluded.page_options ELSE sync_books.page_options END`,
	),
	pageOptionsUpdatedAt: sql`GREATEST(excluded.page_options_updated_at, sync_books.page_options_updated_at)`,
	customCover: sql.raw(
		`CASE WHEN sync_books.deleted OR excluded.deleted THEN NULL WHEN ${CUSTOM_COVER_NEWER} THEN excluded.custom_cover ELSE sync_books.custom_cover END`,
	),
	customCoverUpdatedAt: sql`GREATEST(excluded.custom_cover_updated_at, sync_books.custom_cover_updated_at)`,
	// Once a row is deleted on the server, content stays null — no client push can refill it.
	// Chapter rows (series_id set) are re-derivable from upstream; never store body content
	// for them, regardless of what an old client pushes or what was there before.
	// Compare-and-set on the content revision: content of a lower revision than
	// the stored one (an old client re-uploading its copy) never replaces it.
	content: sql.raw(
		`CASE WHEN ${CLEARS_CONTENT} THEN NULL WHEN ${IS_PAGE_ROW} THEN sync_books.content WHEN ${CONTENT_REV_NOT_OLDER} THEN COALESCE(excluded.content, sync_books.content) ELSE sync_books.content END`,
	),
	coverImage: sql.raw(
		`CASE WHEN ${CLEARS_CONTENT} THEN NULL ELSE COALESCE(excluded.cover_image, sync_books.cover_image) END`,
	),
	// Chapter starts are word positions of one revision.
	chapters: sql.raw(
		`CASE WHEN ${CLEARS_CONTENT} THEN NULL WHEN ${IS_PAGE_ROW} THEN sync_books.chapters WHEN ${CONTENT_REV_NOT_OLDER} THEN COALESCE(excluded.chapters, sync_books.chapters) ELSE sync_books.chapters END`,
	),
	// Word positions too; stored ones were carried to a raised revision before this upsert.
	linkRanges: sql.raw(
		`CASE WHEN ${CLEARS_CONTENT} THEN NULL WHEN ${IS_PAGE_ROW} THEN sync_books.link_ranges WHEN ${CONTENT_REV_NOT_OLDER} THEN COALESCE(excluded.link_ranges, sync_books.link_ranges) ELSE sync_books.link_ranges END`,
	),
	// Fixed per (origin, revision): it lands with the content of a newer revision,
	// and at the same revision only with a replaced text, so a re-upload without
	// markup (any 2.2 client) never wipes it.
	markup: sql.raw(
		`CASE WHEN ${CLEARS_CONTENT} THEN NULL WHEN excluded.content IS NULL OR ${IS_PAGE_ROW} THEN sync_books.markup WHEN excluded.content_rev > sync_books.content_rev THEN excluded.markup WHEN excluded.content_rev = sync_books.content_rev THEN CASE WHEN sync_books.content IS NOT DISTINCT FROM excluded.content THEN sync_books.markup ELSE excluded.markup END ELSE sync_books.markup END`,
	),
	// The version belongs to the text it counts words in, so it moves only with
	// accepted content; a metadata-only push from any client leaves it alone.
	tokenizerVersion: sql.raw(
		`CASE WHEN excluded.content IS NOT NULL AND NOT (${IS_PAGE_ROW}) AND ${CONTENT_REV_NOT_OLDER} THEN excluded.tokenizer_version ELSE sync_books.tokenizer_version END`,
	),
	contentRev: sql.raw(
		`CASE WHEN excluded.content IS NOT NULL AND NOT (${CLEARS_CONTENT}) AND NOT (${IS_PAGE_ROW}) THEN GREATEST(excluded.content_rev, sync_books.content_rev) ELSE sync_books.content_rev END`,
	),
	textRev: sql.raw(
		`CASE WHEN excluded.content IS NOT NULL AND NOT (${CLEARS_CONTENT}) AND NOT (${IS_PAGE_ROW}) AND excluded.content_rev > sync_books.content_rev THEN excluded.text_rev ELSE sync_books.text_rev END`,
	),
	source: sql`COALESCE(excluded.source, sync_books.source)`,
	catalogId: sql`COALESCE(excluded.catalog_id, sync_books.catalog_id)`,
	sourceUrl: sql`COALESCE(excluded.source_url, sync_books.source_url)`,
	// A pair: a newer place revision re-points or clears it, else it is only filled
	// when missing and never moved: a pair a move cleared stays cleared against an
	// older push. A copy holds none: the pull sends it its origin owner's place.
	sourceConnectorId: sql.raw(
		`CASE WHEN ${IS_COPY_ROW} THEN NULL WHEN ${PLACE_NEWER} THEN excluded.source_connector_id WHEN ${NEVER_MOVED} THEN COALESCE(sync_books.source_connector_id, excluded.source_connector_id) ELSE sync_books.source_connector_id END`,
	),
	sourcePath: sql.raw(
		`CASE WHEN ${IS_COPY_ROW} THEN NULL WHEN ${PLACE_NEWER} THEN excluded.source_path WHEN ${NEVER_MOVED} AND sync_books.source_connector_id IS NULL THEN excluded.source_path ELSE sync_books.source_path END`,
	),
	placeUpdatedAt: sql.raw(
		`CASE WHEN ${IS_COPY_ROW} THEN NULL ELSE GREATEST(excluded.place_updated_at, sync_books.place_updated_at) END`,
	),
	// A newer finish revision wins, a cleared finish included. A push without
	// one (a client that pre-dates it, or a book never marked) only fills a
	// missing finish, so it can never undo a newer Mark as not finished.
	finishedAt: sql.raw(
		`CASE WHEN NOT (${SAME_UNIT}) THEN sync_books.finished_at WHEN ${FINISH_REVISION_NEWER} THEN excluded.finished_at WHEN ${FINISH_REVISION_EQUAL} THEN COALESCE(sync_books.finished_at, excluded.finished_at) ELSE sync_books.finished_at END`,
	),
	finishedUpdatedAt: sql.raw(
		`CASE WHEN ${SAME_UNIT} THEN GREATEST(excluded.finished_updated_at, sync_books.finished_updated_at) ELSE sync_books.finished_updated_at END`,
	),
	firstSittingAt: sql`LEAST(sync_books.first_sitting_at, excluded.first_sitting_at)`,
	// Earliest wins rather than last-write-wins: an add date is a fact about the
	// book, not a revision of it, so a device that restored the library (and
	// stamped itself into the date) must not overwrite the original.
	addedAt: sql`LEAST(excluded.added_at, sync_books.added_at)`,
	seriesId: sql`COALESCE(excluded.series_id, sync_books.series_id)`,
	chapterIndex: sql`COALESCE(excluded.chapter_index, sync_books.chapter_index)`,
	chapterSourceUrl: sql`COALESCE(excluded.chapter_source_url, sync_books.chapter_source_url)`,
	// chapter_status overwrites freely — latest write wins, gated by updated_at.
	chapterStatus: lastWriteWins("chapter_status", ">="),
	// Sticky tombstone: deleted=true cannot be flipped back by any client push.
	deleted: sql`sync_books.deleted OR excluded.deleted`,
	// A position not taken for its unit leaves its revision behind too.
	updatedAt: sql.raw(
		`CASE WHEN ${SAME_UNIT} THEN GREATEST(excluded.updated_at, sync_books.updated_at) ELSE sync_books.updated_at END`,
	),
	metadataUpdatedAt: sql`GREATEST(COALESCE(excluded.metadata_updated_at, excluded.updated_at), COALESCE(sync_books.metadata_updated_at, sync_books.updated_at))`,
	// This payload claims nothing about the reader-editable columns, so a
	// surviving row keeps whatever the server already holds.
	...clearedOnDelete((column) => sql.raw(`sync_books.${column}`)),
};

/**
 * A tombstoned book keeps nothing the reader wrote, mirroring the content /
 * cover / chapters rule: a private review outliving the delete is worse than
 * losing it. Applies on both merge paths, because the push that carries the
 * tombstone claims no metadata and would otherwise take the preserving route.
 *
 * `keep` decides what a surviving row gets: its own stored value on the
 * preserving path, a last-write-wins comparison on the claiming one.
 */
function clearedOnDelete(keep: (column: MergeableColumn) => unknown) {
	return Object.fromEntries(
		METADATA_FIELDS.map((field) => {
			const column = toColumn(field) as MergeableColumn;
			return [
				field,
				sql`CASE WHEN sync_books.deleted OR excluded.deleted THEN NULL ELSE ${keep(column)} END`,
			];
		}),
	);
}

/**
 * Merge rules for a payload that does claim the reader-editable columns
 * (`claimsMetadata` is true), so a cleared value propagates as a clear.
 */
export const bookUpsertSet: PgUpdateSetSource<typeof syncBooks> = {
	...bookUpsertSetPreservingMetadata,
	...clearedOnDelete((column) => lastWriteWins(column)),
};

/**
 * The pushed books with each one's first real sitting taken from the sessions
 * in the same push, when that is earlier than what the book carries. Clients
 * from before the marker send sessions but never the marker itself.
 */
export function withFirstSittings(
	books: SyncBook[],
	sessions: readonly Pick<SyncReadingSession, "bookId" | "startedAt" | "durationMs">[],
): SyncBook[] {
	const earliest = new Map<string, number>();
	for (const s of sessions) {
		if (s.durationMs < REAL_SITTING_MS) continue;
		const known = earliest.get(s.bookId);
		if (known === undefined || s.startedAt < known) earliest.set(s.bookId, s.startedAt);
	}
	if (earliest.size === 0) return books;
	return books.map((book) => {
		const sat = earliest.get(book.bookId);
		if (sat === undefined || (book.firstSittingAt != null && book.firstSittingAt <= sat)) {
			return book;
		}
		return { ...book, firstSittingAt: sat };
	});
}

export type SyncBooksUpsert = {
	/** Stamps clamped to the server's clock, for the pushing device to adopt. */
	clamped: SyncPushStamps["books"];
	/** Books whose stored position was newer than the pushed one and stayed. */
	stalePositions: string[];
	/** Books whose pushed position lay past their text and was not taken. */
	rejectedPositions: string[];
	/** Books sent with a place revision whose stored place is the pushed one now. */
	placed: string[];
};

/** A copy's row carries no place revision (`pushedStoragePlace`), so it never counts. */
function keptPushedPlace(
	row: { sourceConnectorId: string | null; sourcePath: string | null; placeUpdatedAt: Date | null },
	stored: { sourceConnectorId: string | null; sourcePath: string | null },
): boolean {
	return (
		row.placeUpdatedAt !== null &&
		row.sourceConnectorId === stored.sourceConnectorId &&
		row.sourcePath === stored.sourcePath
	);
}

/**
 * Writes the pushed books under the merge rules and records the feed events
 * they cause. Shared by the sync route and its tests so both run the same SQL.
 */
export async function upsertSyncBooks(
	tx: Tx,
	userId: string,
	pushed: SyncBook[],
	origins: ReadonlyMap<string, BookOrigin>,
	now = new Date(),
	textRevs: ReadonlyMap<string, number> = new Map(),
): Promise<SyncBooksUpsert> {
	const ids = pushed.map((b) => b.bookId);
	const before = await loadFeedBookStates(tx, userId, ids);
	const stored = await storedPositions(tx, userId, ids);
	const { books, rejected } = withPositionsInText(pushed, stored);
	const after: FeedBookState[] = [];
	const clamped: SyncPushStamps["books"] = [];
	const stale: string[] = [];
	const placed: string[] = [];
	for (const group of groupBooksByMergeRules(books)) {
		const [first] = group;
		if (!first) continue;
		const rows = group.map((book) =>
			bookInsertValues(userId, book, origins.get(book.bookId), textRevs.get(book.bookId)),
		);
		group.forEach((book, i) => {
			const stamps = rows[i] && clampedStamps(book, rows[i]);
			if (stamps) clamped.push(stamps);
		});
		const inserted = new Map(rows.map((row) => [row.bookId, row]));
		// A push may carry more rows than fit Postgres' 65535 bound parameters.
		for (let i = 0; i < rows.length; i += 1000) {
			const merged = await tx
				.insert(syncBooks)
				.values(rows.slice(i, i + 1000))
				.onConflictDoUpdate({ target: bookUpsertTarget, set: bookUpsertSetFor(first) })
				.returning({
					...feedBookColumns,
					updatedAt: syncBooks.updatedAt,
					sourceConnectorId: syncBooks.sourceConnectorId,
					sourcePath: syncBooks.sourcePath,
				});
			for (const { updatedAt, sourceConnectorId, sourcePath, ...state } of merged) {
				after.push(state);
				const row = inserted.get(state.bookId);
				if (!row) continue;
				if (keptPushedPlace(row, { sourceConnectorId, sourcePath })) placed.push(state.bookId);
				if (
					row.positionUnit !== state.positionUnit ||
					keptNewerPosition(row, { ...state, updatedAt })
				) {
					stale.push(state.bookId);
				}
			}
		}
	}
	await recordMergedInto(tx, userId, pushed, stored);
	await recordFeedEvents(tx, userId, before, after, now);
	return { clamped, stalePositions: stale, rejectedPositions: rejected, placed };
}

/**
 * Marks the page books this push merged away with the book they went into, so
 * a device still holding one carries its reading there. Only a row this push
 * tombstoned, and only into a live page book of the same account and file:
 * a plain delete, a client's claim about another book or a later push never
 * sets or moves it.
 */
async function recordMergedInto(
	tx: Tx,
	userId: string,
	pushed: readonly SyncBook[],
	stored: ReadonlyMap<string, StoredPosition>,
): Promise<void> {
	const merged = pushed.filter(
		(b) => b.deleted && b.mergedInto && stored.get(b.bookId)?.deleted === false,
	);
	for (const book of merged) {
		const recorded = await tx.execute(sql`
			UPDATE sync_books AS d SET merged_into = k.book_id
			FROM sync_books AS k
			WHERE d.user_id = ${userId} AND d.book_id = ${book.bookId}
				AND d.deleted AND d.merged_into IS NULL AND d.position_unit = 'page'
				AND k.user_id = d.user_id AND k.book_id = ${book.mergedInto}
				AND k.book_id <> d.book_id AND NOT k.deleted AND k.position_unit = 'page'
				AND k.source_sha256 = d.source_sha256 AND k.word_count IS NOT DISTINCT FROM d.word_count`);
		if (!recorded.rowCount) continue;
		// The kept book carries on the merged one's buddy reads; left behind on the tombstone they would end at settle.
		await tx.execute(sql`
			UPDATE buddy_read_member SET book_id = ${book.mergedInto}
			WHERE user_id = ${userId} AND book_id = ${book.bookId} AND state = 'active'`);
	}
}

/** The position merge takes the pushed word on `>=`, so a word other than the
 *  pushed one survived only under a strictly newer stored revision. */
export function keptNewerPosition(
	pushed: { wordPosition: number; updatedAt: Date },
	stored: { wordPosition: number; updatedAt: Date; deleted: boolean },
): boolean {
	return (
		!stored.deleted &&
		stored.wordPosition !== pushed.wordPosition &&
		stored.updatedAt.getTime() > pushed.updatedAt.getTime()
	);
}

type StoredPosition = {
	positionUnit: string;
	hasText: boolean;
	isChapter: boolean;
	wordPosition: number;
	wordCount: number | null;
	contentRev: number;
	updatedAt: Date;
	deleted: boolean;
};

async function storedPositions(
	tx: Tx,
	userId: string,
	bookIds: readonly string[],
): Promise<Map<string, StoredPosition>> {
	if (bookIds.length === 0) return new Map();
	const rows = await tx
		.select({
			bookId: syncBooks.bookId,
			positionUnit: syncBooks.positionUnit,
			hasText: sql<boolean>`COALESCE(${syncBooks.content}, '') <> ''`,
			isChapter: sql<boolean>`${syncBooks.seriesId} IS NOT NULL`,
			wordPosition: syncBooks.wordPosition,
			wordCount: syncBooks.wordCount,
			contentRev: syncBooks.contentRev,
			updatedAt: syncBooks.updatedAt,
			deleted: syncBooks.deleted,
		})
		.from(syncBooks)
		.where(and(eq(syncBooks.userId, userId), inArray(syncBooks.bookId, [...bookIds])));
	return new Map(rows.map(({ bookId, ...row }) => [bookId, row]));
}

/** `word_position` is a Postgres integer; a larger value would fail the whole push. */
const POSITION_CEILING = 2_147_483_647;

/**
 * The word count the row holds once the push lands, by the same content
 * revision rule as the `word_count` merge. Null when nothing counted the text.
 */
function wordCountAfterPush(book: SyncBook, stored: StoredPosition | undefined): number | null {
	if (stored && insertedContentRev(book) < stored.contentRev) return stored.wordCount;
	return book.wordCount ?? stored?.wordCount ?? null;
}

/** `UNIT_AFTER_PUSH` for a row already stored. */
function unitAfterPush(book: SyncBook, stored: StoredPosition): string {
	if (stored.positionUnit === "page") return "page";
	return book.positionUnit === "page" && !stored.hasText && !stored.isChapter ? "page" : "word";
}

function insertedContentRev(book: SyncBook): number {
	return !book.deleted && !book.seriesId
		? (book.contentRev ?? FIRST_CONTENT_REV)
		: FIRST_CONTENT_REV;
}

/**
 * Pushed positions past the end of their text are not taken: clamping one
 * would invent a place the reader never was. Such a book keeps the stored
 * position with its own stamp, like an unplaced one, so no device adopts it.
 * A position equal to the word count still counts as the end of the book.
 */
export function withPositionsInText(
	books: SyncBook[],
	stored: ReadonlyMap<string, StoredPosition>,
): { books: SyncBook[]; rejected: string[] } {
	const rejected: string[] = [];
	const checked = books.map((b) => {
		const row = stored.get(b.bookId);
		if (b.deleted || row?.deleted) {
			return b.wordPosition > POSITION_CEILING ? { ...b, wordPosition: row?.wordPosition ?? 0 } : b;
		}
		// The merge leaves such a position out; it is no word past any text.
		if (row && unitAfterPush(b, row) !== (b.positionUnit ?? "word")) return b;
		const count = wordCountAfterPush(b, row);
		const ceiling =
			count !== null && count > 0 ? Math.min(count, POSITION_CEILING) : POSITION_CEILING;
		if (b.wordPosition <= ceiling) return b;
		rejected.push(b.bookId);
		return {
			...b,
			wordPosition: row?.wordPosition ?? 0,
			updatedAt: row?.updatedAt.getTime() ?? 0,
			metadataUpdatedAt: b.metadataUpdatedAt ?? b.updatedAt,
		};
	});
	return { books: checked, rejected };
}

function clampedStamps(
	book: SyncBook,
	row: { updatedAt: Date; metadataUpdatedAt: Date; seriesUpdatedAt: Date | null },
): SyncPushStamps["books"][number] | null {
	const updatedAt = row.updatedAt.getTime();
	const metadataUpdatedAt = row.metadataUpdatedAt.getTime();
	const seriesUpdatedAt = row.seriesUpdatedAt?.getTime();
	const isClamped =
		updatedAt < book.updatedAt ||
		metadataUpdatedAt < (book.metadataUpdatedAt ?? book.updatedAt) ||
		(seriesUpdatedAt !== undefined &&
			book.seriesUpdatedAt != null &&
			seriesUpdatedAt < book.seriesUpdatedAt);
	return isClamped
		? {
				bookId: book.bookId,
				updatedAt,
				metadataUpdatedAt,
				...(seriesUpdatedAt !== undefined && { seriesUpdatedAt }),
			}
		: null;
}
