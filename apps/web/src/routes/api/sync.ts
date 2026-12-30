import {
	BOOK_REVISIONS_CAPABILITY,
	parseSyncCapabilities,
	SYNC_CAPABILITIES_HEADER,
	SYNC_HAVE_PICTURES_HEADER,
	SYNC_HAVE_REVS_HEADER,
	type SyncBook,
	type SyncPush,
	SyncPushSchema,
	type SyncPushStamps,
} from "@lesefluss/core";
import { createFileRoute } from "@tanstack/react-router";
import { and, eq, inArray, isNull, notInArray, or, type SQL, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { type DbExecutor, db } from "~/db";
import {
	syncBookCopy,
	syncBooks,
	syncGlossaryEntries,
	syncHighlights,
	syncReadingSessions,
	syncSeries,
} from "~/db/schema";
import { admitContentRevisions, recordRevisions, revisionMapBytes } from "~/lib/book-revisions";
import {
	contentQuotaExceededResponse,
	fitPushToContentQuota,
	lockContentQuota,
} from "~/lib/content-quota";
import { cors } from "~/lib/cors-middleware";
import { takenDownBookIds } from "~/lib/moderation/takedown";
import type { BookOrigin } from "~/lib/origin";
import { releaseUnreferencedOriginalsOf } from "~/lib/originals/service";
import { readBodyCapped } from "~/lib/public-form";
import { anchorsAtRowRevisions } from "~/lib/revision-remap";
import { requireAuth } from "~/lib/session-middleware";
import { settleBuddyReads } from "~/lib/social/buddy-reads";
import { keyWaitingShareEntries } from "~/lib/social/collection-shares";
import { dropDeadProfileHighlights } from "~/lib/social/profile-highlights";
import { admitMarkup, confineCopyImages } from "~/lib/sync-book-markup";
import { upsertSyncBooks, withFirstSittings } from "~/lib/sync-book-upsert";
import { tombstoneBookmarksOfDeletedBooks, upsertSyncBookmarks } from "~/lib/sync-bookmark-upsert";
import { withheldBookIds } from "~/lib/sync-capability-gate";
import {
	upsertSyncCollectionBooks,
	upsertSyncCollectionEntries,
	upsertSyncCollections,
} from "~/lib/sync-collection-upsert";
import { upsertSyncConnectors } from "~/lib/sync-connector-upsert";
import { upsertSyncCustomThemes } from "~/lib/sync-custom-theme-upsert";
import { admitGlossaryImages } from "~/lib/sync-glossary-images";
import { upsertSyncGoals } from "~/lib/sync-goal-upsert";
import { answerPull, enforceSyncRateLimit } from "~/lib/sync-pull";
import { upsertSyncSavedMixes } from "~/lib/sync-saved-mix-upsert";
import { upsertSyncSettings } from "~/lib/sync-settings-upsert";
import { upsertSyncSmartShelves } from "~/lib/sync-smart-shelf-upsert";
import { upsertSyncSpeedTests } from "~/lib/sync-speed-test-upsert";
import { upsertSyncWishlist } from "~/lib/sync-wishlist-upsert";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function copyOriginsFor(
	exec: DbExecutor,
	userId: string,
	bookIds: string[],
): Promise<Map<string, BookOrigin>> {
	if (bookIds.length === 0) return new Map();
	const rows = await exec
		.select({
			bookId: syncBookCopy.bookId,
			originUserId: syncBookCopy.originUserId,
			originBookId: syncBookCopy.originBookId,
		})
		.from(syncBookCopy)
		.where(and(eq(syncBookCopy.userId, userId), inArray(syncBookCopy.bookId, bookIds)));
	return new Map(rows.map((r) => [r.bookId, r]));
}

/**
 * Drops pushed copies whose recorded origin already has a live row in the
 * account under another book id; storing them would break the one-live-copy-
 * per-origin rule and abort the whole push.
 */
async function withoutDuplicateOrigins(
	exec: DbExecutor,
	userId: string,
	books: SyncBook[],
	origins: Map<string, BookOrigin>,
): Promise<SyncBook[]> {
	if (origins.size === 0) return books;
	const live = await exec
		.select({
			bookId: syncBooks.bookId,
			originUserId: syncBooks.originUserId,
			originBookId: syncBooks.originBookId,
		})
		.from(syncBooks)
		.where(and(eq(syncBooks.userId, userId), eq(syncBooks.deleted, false)));
	const key = (o: BookOrigin) => `${o.originUserId}:${o.originBookId}`;
	const liveByOrigin = new Map(live.map((r) => [key(r), r.bookId]));
	const seen = new Set<string>();
	return books.filter((book) => {
		const origin = origins.get(book.bookId);
		if (!origin || book.deleted) return true;
		const k = key(origin);
		const holder = liveByOrigin.get(k);
		if (holder && holder !== book.bookId) return false;
		if (!holder && seen.has(k)) return false;
		seen.add(k);
		return true;
	});
}

// Rows per statement: a push may carry more rows than fit Postgres' 65535 bound parameters.
const SYNC_CHUNK_SIZE = 1000;

// A first sync sends every book's content in one push, so the cap sits above the
// default content quota (500 MiB) and just under V8's longest string (2^29 - 24 chars),
// where request.json() gave up before; it bounds what one request can make the server buffer.
const DEFAULT_SYNC_PUSH_MAX_BYTES = 511 * 1024 * 1024;

function syncPushMaxBytes(): number {
	const fromEnv = Number(process.env.SYNC_PUSH_MAX_BYTES);
	return Number.isFinite(fromEnv) && fromEnv > 0 ? fromEnv : DEFAULT_SYNC_PUSH_MAX_BYTES;
}

async function readPushBody(request: Request): Promise<{ body: unknown } | Response> {
	const text = await readBodyCapped(request, syncPushMaxBytes());
	if (text === null) return Response.json({ error: "Payload too large" }, { status: 413 });
	try {
		return { body: JSON.parse(text) };
	} catch {
		return Response.json({ error: "Invalid JSON" }, { status: 400 });
	}
}

/** Rows not tied to any of `bookIds`; book-less rows (global glossary entries) included. */
function outsideBooks(column: AnyPgColumn, bookIds: string[]): SQL | undefined {
	if (bookIds.length === 0) return undefined;
	return or(isNull(column), notInArray(column, bookIds));
}

/** One array parameter, so a push listing 50,000 books stays under the bind limit. */
function ofBooks(column: AnyPgColumn, bookIds: string[]): SQL {
	return sql`${column} = ANY(${sql.param(bookIds)}::text[])`;
}

/**
 * Upsert guard for rows of books withheld from this client: it never pulls
 * their newer state, so a stale local copy may add a row or carry an edit at
 * least as new, but never revert one.
 */
function notOlderForBooks(
	table: "sync_highlights" | "sync_glossary_entries",
	bookIds: string[],
): { setWhere: SQL } | Record<string, never> {
	if (bookIds.length === 0) return {};
	const t = sql.raw(table);
	const ids = sql.join(
		bookIds.map((id) => sql`${id}`),
		sql`, `,
	);
	return {
		setWhere: sql`${t}.book_id IS NULL OR ${t}.book_id NOT IN (${ids}) OR excluded.updated_at >= ${t}.updated_at`,
	};
}

/** Convert Unix ms to a Postgres Date */
function toDate(ms: number): Date {
	return new Date(ms);
}

// ---------------------------------------------------------------------------
// Route
// ---------------------------------------------------------------------------

export const Route = createFileRoute("/api/sync")({
	server: {
		middleware: [cors, requireAuth],
		handlers: {
			// -----------------------------------------------------------------
			// GET /api/sync - pull all user data
			// -----------------------------------------------------------------
			GET: async ({ request, context }) => {
				const userId = context.user.id;
				const limited = enforceSyncRateLimit(userId);
				if (limited) return limited;
				// Lists that outgrow a header go to POST /api/sync/pull instead.
				const haveIds = new Set(
					(request.headers.get("x-sync-have") ?? "").split(",").filter(Boolean),
				);
				return answerPull(
					userId,
					request,
					haveIds,
					request.headers.get(SYNC_HAVE_REVS_HEADER),
					request.headers.get(SYNC_HAVE_PICTURES_HEADER),
				);
			},

			// -----------------------------------------------------------------
			// POST /api/sync - push full snapshot, return merged state
			// -----------------------------------------------------------------
			POST: async ({ request, context }) => {
				const userId = context.user.id;
				const limited = enforceSyncRateLimit(userId);
				if (limited) return limited;

				const read = await readPushBody(request);
				if (read instanceof Response) return read;
				const parsed = SyncPushSchema.safeParse(read.body);
				if (!parsed.success) {
					return Response.json(
						{ error: "Invalid payload", issues: parsed.error.issues },
						{ status: 400 },
					);
				}

				const payload: SyncPush = parsed.data;
				const capabilities = parseSyncCapabilities(request.headers.get(SYNC_CAPABILITIES_HEADER));

				// Outside the transaction: the check is CPU-bound and needs neither the
				// connection nor the quota lock.
				const markupAdmitted = admitMarkup(payload.books, capabilities);
				const { fitted: quotaFit, stamps } = await db.transaction(async (tx) => {
					// First, so a share accepted meanwhile cannot land a live copy of an
					// origin between the duplicate check below and the upsert.
					await lockContentQuota(tx, userId);
					// A book removed by a takedown never comes back, not even from a
					// device that was offline when it happened and still holds a copy.
					const takenDown = await takenDownBookIds(
						tx,
						userId,
						payload.books.map((b) => b.bookId),
					);
					const pushedBooks = markupAdmitted.filter((b) => !takenDown.has(b.bookId));
					// A copy pushed back after Clear cloud data keeps its recorded origin,
					// unless the account meanwhile holds another live copy of that origin:
					// then the stale row stays on the device and is not stored again.
					const origins = await copyOriginsFor(
						tx,
						userId,
						pushedBooks.map((b) => b.bookId),
					);
					const revisions = await admitContentRevisions(
						tx,
						userId,
						await withoutDuplicateOrigins(tx, userId, pushedBooks, origins),
						origins,
						capabilities,
					);
					const fitted = await fitPushToContentQuota(
						tx,
						userId,
						await confineCopyImages(tx, userId, revisions.books, origins),
						revisionMapBytes(revisions.introduced),
					);
					const recorded = await recordRevisions(tx, revisions.introduced, fitted.books);
					const anchors = await anchorsAtRowRevisions(
						tx,
						userId,
						{
							books: fitted.books,
							highlights: (payload.highlights ?? []).filter((h) => !takenDown.has(h.bookId)),
							readingSessions: payload.readingSessions,
							readingGoals: payload.readingGoals?.filter((g) => !takenDown.has(g.bookId)),
							bookmarks: payload.bookmarks?.filter((b) => !takenDown.has(b.bookId)),
						},
						revisions.claims,
						capabilities.has(BOOK_REVISIONS_CAPABILITY),
					);
					// Before the upsert, so a first sitting in this push is already a
					// want-to-reading transition for the feed.
					const books = withFirstSittings(anchors.books, anchors.readingSessions);
					const { highlights } = anchors;
					const pictureRoom = Math.max(0, fitted.quota.quotaBytes - fitted.quota.usedBytes);
					const glossaryImages = await admitGlossaryImages(
						tx,
						userId,
						(payload.glossaryEntries ?? []).filter(
							(e) => e.bookId === null || e.bookId === undefined || !takenDown.has(e.bookId),
						),
						pictureRoom,
					);
					const glossaryEntries = glossaryImages.admitted;
					// A book whose anchors were left out is as unknown to this push as a
					// withheld one: what it lacks of them is no deletion, and it may not
					// revert newer rows.
					const withheld = [
						...new Set([...(await withheldBookIds(tx, userId, capabilities)), ...anchors.unplaced]),
					];
					// So is a book the client holds at a revision with older text, for its highlights:
					// the client's intake keeps the newer ones from it until it catches up.
					// Its glossary is not held back, so that stays a full set.
					const highlightsUnknownFor = [...new Set([...withheld, ...anchors.behind])];
					const listedBookIds = pushedBooks.map((b) => b.bookId);
					const speaksForAbsence = (sent: unknown[] | undefined) =>
						sent !== undefined && (sent.length > 0 || capabilities.has(BOOK_REVISIONS_CAPABILITY));

					// --- Books: batched upsert ---
					// Grouped by what the payload claims (reader-editable columns, the
					// hide-from-profile flag). A client build that pre-dates a column omits
					// it entirely, and `bookInsertValues` has to turn that into a default to
					// build a row; merging those defaults would erase what an up-to-date
					// device wrote the first time an older one pushed a newer position.
					const upserted = await upsertSyncBooks(
						tx,
						userId,
						books,
						origins,
						new Date(),
						revisions.textRevs,
					);

					// --- Series: batched upsert ---
					if (payload.series && payload.series.length > 0) {
						await tx
							.insert(syncSeries)
							.values(
								payload.series.map((s) => ({
									userId,
									seriesId: s.seriesId,
									title: s.title,
									author: s.author,
									coverImage: s.coverImage ?? null,
									description: s.description,
									sourceUrl: s.sourceUrl,
									tocUrl: s.tocUrl,
									provider: s.provider,
									lastCheckedAt: s.lastCheckedAt ? toDate(s.lastCheckedAt) : null,
									createdAt: toDate(s.createdAt),
									deleted: s.deleted,
									updatedAt: toDate(s.updatedAt),
								})),
							)
							.onConflictDoUpdate({
								target: [syncSeries.userId, syncSeries.seriesId],
								set: {
									title: sql`CASE WHEN excluded.updated_at >= sync_series.updated_at THEN excluded.title ELSE sync_series.title END`,
									author: sql`CASE WHEN excluded.updated_at >= sync_series.updated_at THEN excluded.author ELSE sync_series.author END`,
									coverImage: sql`CASE WHEN excluded.updated_at >= sync_series.updated_at THEN excluded.cover_image ELSE sync_series.cover_image END`,
									description: sql`CASE WHEN excluded.updated_at >= sync_series.updated_at THEN excluded.description ELSE sync_series.description END`,
									tocUrl: sql`CASE WHEN excluded.updated_at >= sync_series.updated_at THEN excluded.toc_url ELSE sync_series.toc_url END`,
									lastCheckedAt: sql`CASE WHEN excluded.updated_at >= sync_series.updated_at THEN excluded.last_checked_at ELSE sync_series.last_checked_at END`,
									// Sticky tombstone parallel to sync_books.
									deleted: sql`sync_series.deleted OR excluded.deleted`,
									updatedAt: sql`GREATEST(excluded.updated_at, sync_series.updated_at)`,
								},
							});

						// Cascade: tombstone every chapter row for an incoming deleted
						// series. The client now hard-deletes chapter rows on series-delete
						// and never pushes them, so without this the server would still
						// hand them to other devices on pull. Sticky tombstone semantics on
						// sync_books.deleted prevent later resurrection. (TASK-102)
						const deletedSeriesIds = payload.series.filter((s) => s.deleted).map((s) => s.seriesId);
						if (deletedSeriesIds.length > 0) {
							await tx
								.update(syncBooks)
								.set({ deleted: true, updatedAt: new Date() })
								.where(
									and(
										eq(syncBooks.userId, userId),
										inArray(syncBooks.seriesId, deletedSeriesIds),
										eq(syncBooks.deleted, false),
									),
								);
						}
					}

					// --- Settings: upsert ---
					const clampedSettings = payload.settings
						? await upsertSyncSettings(tx, userId, payload.settings)
						: null;

					// --- Highlights: batched upsert + tombstone missing ---
					// A push speaks for the rows it leaves out only of the books it lists
					// (glossary: and of no book). A field left out speaks for none, and so
					// does an empty list from a client without book revisions: a 2.2 build
					// sends one for a sync toggle that is off.
					if (highlights.length > 0) {
						for (let i = 0; i < highlights.length; i += SYNC_CHUNK_SIZE) {
							await tx
								.insert(syncHighlights)
								.values(
									highlights.slice(i, i + SYNC_CHUNK_SIZE).map((h) => ({
										userId,
										highlightId: h.highlightId,
										bookId: h.bookId,
										startWord: h.startWord,
										startCharInWord: h.startCharInWord,
										endWord: h.endWord,
										endCharInWord: h.endCharInWord,
										color: h.color,
										note: h.note,
										text: h.text ?? null,
										anchorSnapped: h.anchorSnapped,
										deleted: h.deleted,
										createdAt: toDate(h.createdAt),
										updatedAt: toDate(h.updatedAt),
									})),
								)
								.onConflictDoUpdate({
									target: [syncHighlights.userId, syncHighlights.highlightId],
									set: {
										bookId: sql`excluded.book_id`,
										startWord: sql`excluded.start_word`,
										startCharInWord: sql`excluded.start_char_in_word`,
										endWord: sql`excluded.end_word`,
										endCharInWord: sql`excluded.end_char_in_word`,
										color: sql`excluded.color`,
										note: sql`excluded.note`,
										text: sql`COALESCE(excluded.text, sync_highlights.text)`,
										// The flag is server-only, so a push that leaves the anchor where the remap put it keeps it.
										anchorSnapped: sql`CASE WHEN (sync_highlights.start_word, sync_highlights.start_char_in_word, sync_highlights.end_word, sync_highlights.end_char_in_word) = (excluded.start_word, excluded.start_char_in_word, excluded.end_word, excluded.end_char_in_word) THEN sync_highlights.anchor_snapped OR excluded.anchor_snapped ELSE excluded.anchor_snapped END`,
										deleted: sql`excluded.deleted`,
										updatedAt: sql`excluded.updated_at`,
									},
									...notOlderForBooks("sync_highlights", highlightsUnknownFor),
								});
						}
					}
					if (speaksForAbsence(payload.highlights) && listedBookIds.length > 0) {
						const pushIds = highlights.map((h) => h.highlightId);
						await tx
							.update(syncHighlights)
							.set({ deleted: true, updatedAt: new Date() })
							.where(
								and(
									eq(syncHighlights.userId, userId),
									eq(syncHighlights.deleted, false),
									ofBooks(syncHighlights.bookId, listedBookIds),
									pushIds.length > 0 ? notInArray(syncHighlights.highlightId, pushIds) : undefined,
									outsideBooks(syncHighlights.bookId, highlightsUnknownFor),
								),
							);
					}

					// --- Glossary entries: batched upsert + tombstone missing ---
					// A device that predates pictures sends no `image`, which keeps the stored one.
					for (const [entries, image] of [
						[glossaryEntries.filter((e) => e.image !== undefined), sql`excluded.image`],
						[
							glossaryEntries.filter((e) => e.image === undefined),
							sql`CASE WHEN excluded.deleted THEN NULL ELSE sync_glossary_entries.image END`,
						],
					] as const) {
						if (entries.length === 0) continue;
						await tx
							.insert(syncGlossaryEntries)
							.values(
								entries.map((e) => ({
									userId,
									entryId: e.entryId,
									bookId: e.bookId,
									label: e.label,
									notes: e.notes,
									color: e.color,
									hideMarker: e.hideMarker,
									image: e.deleted ? null : (e.image ?? null),
									deleted: e.deleted,
									createdAt: toDate(e.createdAt),
									updatedAt: toDate(e.updatedAt),
								})),
							)
							.onConflictDoUpdate({
								target: [syncGlossaryEntries.userId, syncGlossaryEntries.entryId],
								set: {
									bookId: sql`excluded.book_id`,
									label: sql`excluded.label`,
									notes: sql`excluded.notes`,
									color: sql`excluded.color`,
									hideMarker: sql`excluded.hide_marker`,
									image,
									deleted: sql`excluded.deleted`,
									updatedAt: sql`excluded.updated_at`,
								},
								...notOlderForBooks("sync_glossary_entries", withheld),
							});
					}
					if (speaksForAbsence(payload.glossaryEntries)) {
						const pushIds = glossaryEntries.map((e) => e.entryId);
						await tx
							.update(syncGlossaryEntries)
							.set({ deleted: true, image: null, updatedAt: new Date() })
							.where(
								and(
									eq(syncGlossaryEntries.userId, userId),
									eq(syncGlossaryEntries.deleted, false),
									or(
										isNull(syncGlossaryEntries.bookId),
										ofBooks(syncGlossaryEntries.bookId, listedBookIds),
									),
									pushIds.length > 0 ? notInArray(syncGlossaryEntries.entryId, pushIds) : undefined,
									outsideBooks(syncGlossaryEntries.bookId, withheld),
								),
							);
					}

					// --- Reading sessions: upsert (no tombstone-on-omission) ---
					// The row with the higher updatedAt wins. We do NOT mark missing rows as
					// deleted: pushes are incremental against a watermark, so an omitted row
					// is usually one already sent. Deletions arrive through the
					// delete-session and wipe-sessions endpoints instead, and a tombstoned
					// row is left untouched here, so a device still holding a copy (any
					// client version) cannot bring it back.
					for (let i = 0; i < anchors.readingSessions.length; i += SYNC_CHUNK_SIZE) {
						await tx
							.insert(syncReadingSessions)
							.values(
								anchors.readingSessions.slice(i, i + SYNC_CHUNK_SIZE).map((r) => ({
									userId,
									sessionId: r.sessionId,
									bookId: r.bookId,
									mode: r.mode,
									startedAt: toDate(r.startedAt),
									endedAt: toDate(r.endedAt),
									durationMs: r.durationMs,
									wordsRead: r.wordsRead,
									startWord: r.startWord,
									endWord: r.endWord,
									furthestWord: r.furthestWord ?? null,
									wpmAvg: r.wpmAvg,
									fontSize: r.fontSize ?? null,
									segmentWpm: r.segmentWpm ?? null,
									updatedAt: toDate(r.updatedAt),
								})),
							)
							.onConflictDoUpdate({
								target: [syncReadingSessions.userId, syncReadingSessions.sessionId],
								set: {
									bookId: sql`CASE WHEN excluded.updated_at >= sync_reading_sessions.updated_at THEN excluded.book_id ELSE sync_reading_sessions.book_id END`,
									mode: sql`CASE WHEN excluded.updated_at >= sync_reading_sessions.updated_at THEN excluded.mode ELSE sync_reading_sessions.mode END`,
									startedAt: sql`CASE WHEN excluded.updated_at >= sync_reading_sessions.updated_at THEN excluded.started_at ELSE sync_reading_sessions.started_at END`,
									endedAt: sql`CASE WHEN excluded.updated_at >= sync_reading_sessions.updated_at THEN excluded.ended_at ELSE sync_reading_sessions.ended_at END`,
									durationMs: sql`CASE WHEN excluded.updated_at >= sync_reading_sessions.updated_at THEN excluded.duration_ms ELSE sync_reading_sessions.duration_ms END`,
									wordsRead: sql`CASE WHEN excluded.updated_at >= sync_reading_sessions.updated_at THEN excluded.words_read ELSE sync_reading_sessions.words_read END`,
									startWord: sql`CASE WHEN excluded.updated_at >= sync_reading_sessions.updated_at THEN excluded.start_word ELSE sync_reading_sessions.start_word END`,
									endWord: sql`CASE WHEN excluded.updated_at >= sync_reading_sessions.updated_at THEN excluded.end_word ELSE sync_reading_sessions.end_word END`,
									wpmAvg: sql`CASE WHEN excluded.updated_at >= sync_reading_sessions.updated_at THEN excluded.wpm_avg ELSE sync_reading_sessions.wpm_avg END`,
									// An older client sends no furthest word; keep one a newer client stored.
									furthestWord: sql`CASE WHEN excluded.updated_at >= sync_reading_sessions.updated_at THEN COALESCE(excluded.furthest_word, sync_reading_sessions.furthest_word) ELSE sync_reading_sessions.furthest_word END`,
									fontSize: sql`CASE WHEN excluded.updated_at >= sync_reading_sessions.updated_at THEN COALESCE(excluded.font_size, sync_reading_sessions.font_size) ELSE sync_reading_sessions.font_size END`,
									segmentWpm: sql`CASE WHEN excluded.updated_at >= sync_reading_sessions.updated_at THEN COALESCE(excluded.segment_wpm, sync_reading_sessions.segment_wpm) ELSE sync_reading_sessions.segment_wpm END`,
									updatedAt: sql`GREATEST(excluded.updated_at, sync_reading_sessions.updated_at)`,
								},
								setWhere: sql`sync_reading_sessions.deleted = false`,
							});
					}
					// Absent from clients that pre-date goals: nothing to merge.
					if (anchors.readingGoals) {
						await upsertSyncGoals(tx, userId, anchors.readingGoals);
					}
					// Absent from clients that pre-date collections: nothing to merge.
					let refusedCovers: string[] = [];
					if (payload.collections) {
						refusedCovers = await upsertSyncCollections(
							tx,
							userId,
							payload.collections,
							Math.max(0, pictureRoom - glossaryImages.grownBytes),
						);
					}
					if (payload.collectionBooks) {
						await upsertSyncCollectionBooks(tx, userId, payload.collectionBooks);
					}
					if (payload.collectionEntries) {
						await upsertSyncCollectionEntries(tx, userId, payload.collectionEntries);
					}
					if (payload.smartShelves) {
						await upsertSyncSmartShelves(tx, userId, payload.smartShelves);
					}
					// Absent from clients that pre-date bookmarks: nothing to merge.
					if (anchors.bookmarks) {
						await upsertSyncBookmarks(tx, userId, anchors.bookmarks);
					}
					// After the book and series upserts, so a book deleted in this push
					// (by any client version) takes its bookmarks along.
					if (
						payload.bookmarks?.length ||
						payload.books.some((b) => b.deleted) ||
						payload.series.some((s) => s.deleted)
					) {
						await tombstoneBookmarksOfDeletedBooks(tx, userId);
					}
					// After the highlight tombstones and book deletes of this push.
					await dropDeadProfileHighlights(tx, userId);
					// Absent from clients that pre-date the wishlist: nothing to merge.
					if (payload.wishlist) {
						await upsertSyncWishlist(tx, userId, payload.wishlist);
					}
					if (payload.connectors) {
						await upsertSyncConnectors(tx, userId, payload.connectors);
					}
					// Absent from older clients and with stats sync off: nothing to merge.
					if (payload.speedTests) {
						await upsertSyncSpeedTests(tx, userId, payload.speedTests);
					}
					if (payload.customThemes) {
						await upsertSyncCustomThemes(tx, userId, payload.customThemes);
					}
					if (payload.savedMixes) {
						await upsertSyncSavedMixes(tx, userId, payload.savedMixes);
					}
					if (upserted.rejectedPositions.length > 0) {
						console.warn(
							`sync: rejected ${upserted.rejectedPositions.length} positions past the text`,
						);
					}
					const stamps: SyncPushStamps = {
						books: upserted.clamped,
						settingsUpdatedAt: clampedSettings,
						...(anchors.unplaced.size > 0 && { unplacedAnchorBookIds: [...anchors.unplaced] }),
						...(upserted.stalePositions.length > 0 && {
							stalePositionBookIds: upserted.stalePositions,
						}),
						...(upserted.rejectedPositions.length > 0 && {
							rejectedPositionBookIds: upserted.rejectedPositions,
						}),
						...(upserted.placed.length > 0 && { placedBookIds: upserted.placed }),
						...(recorded.some((r) => r.fromRev !== r.rev) && {
							admittedRevisions: recorded
								.filter((r) => r.fromRev !== r.rev)
								.map((r) => ({ bookId: r.bookId, contentRev: r.rev })),
						}),
						...(refusedCovers.length > 0 && { refusedCollectionCoverIds: refusedCovers }),
						...(glossaryImages.refused.length > 0 && {
							refusedGlossaryImageIds: glossaryImages.refused,
						}),
						...(revisions.refused.size > 0 && {
							refusedRevisions: [...revisions.refused].map(([bookId, reason]) => ({
								bookId,
								reason,
							})),
						}),
					};
					return { fitted, stamps };
				});
				const hasClamped =
					stamps.books.length > 0 ||
					stamps.settingsUpdatedAt !== null ||
					stamps.unplacedAnchorBookIds !== undefined ||
					stamps.stalePositionBookIds !== undefined ||
					stamps.rejectedPositionBookIds !== undefined ||
					stamps.placedBookIds !== undefined ||
					stamps.refusedRevisions !== undefined ||
					stamps.refusedCollectionCoverIds !== undefined ||
					stamps.refusedGlossaryImageIds !== undefined ||
					stamps.admittedRevisions !== undefined;

				try {
					await keyWaitingShareEntries(userId, {
						hashed: payload.books.flatMap((b) => (b.sourceSha256 && !b.deleted ? [b.bookId] : [])),
						deleted: payload.books.flatMap((b) => (b.deleted ? [b.bookId] : [])),
					});
				} catch (err) {
					console.error("sync: share keying failed", err);
				}
				try {
					await settleBuddyReads(
						userId,
						payload.books.map((b) => b.bookId),
					);
				} catch (err) {
					console.error("sync: buddy-read settle failed", err);
				}
				if (payload.books.some((b) => b.deleted) || payload.series.some((s) => s.deleted)) {
					releaseUnreferencedOriginalsOf(userId);
				}

				// Everything else in the push is committed; the 413 only reports the
				// content that did not fit, so the client stops re-uploading it.
				if (quotaFit.rejected.size > 0) {
					return contentQuotaExceededResponse(
						quotaFit.quota,
						quotaFit.rejected,
						hasClamped ? stamps : undefined,
					);
				}

				// No merged snapshot: the client pulls with GET, so building one here is
				// a wasted query and a wasted download on every push.
				return hasClamped ? Response.json(stamps) : new Response(null, { status: 204 });
			},
		},
	},
});
