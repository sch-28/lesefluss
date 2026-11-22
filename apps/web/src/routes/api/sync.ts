import {
	BOOK_FORMAT_CAPABILITY,
	BOOK_REVISIONS_CAPABILITY,
	type BookRevisionMap,
	type BookStatus,
	FIRST_CONTENT_REV,
	type HaveRev,
	parseHaveRevs,
	parseSyncCapabilities,
	pick,
	SERVER_SYNC_CAPABILITIES,
	SYNC_CAPABILITIES_HEADER,
	SYNC_HAVE_REVS_HEADER,
	SYNCED_SETTING_KEYS,
	type SyncBook,
	type SyncCollection,
	type SyncCollectionBook,
	type SyncGlossaryEntry,
	type SyncPulledBookmark,
	type SyncPulledHighlight,
	type SyncPush,
	SyncPushSchema,
	type SyncPushStamps,
	type SyncReadingGoal,
	type SyncReadingSession,
	type SyncResponse,
	type SyncSeries,
	type SyncSettings,
	type SyncSmartShelf,
	type SyncSpeedTest,
	type SyncWishlistItem,
	serializeBookMarkup,
	textChangedSince,
} from "@lesefluss/core";
import { createFileRoute } from "@tanstack/react-router";
import { and, eq, gt, inArray, isNull, notInArray, or, type SQL, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { type DbExecutor, db, type Tx } from "~/db";
import {
	syncBookCopy,
	syncBookmarks,
	syncBooks,
	syncCollectionBooks,
	syncCollections,
	syncGlossaryEntries,
	syncHighlights,
	syncReadingGoals,
	syncReadingSessions,
	syncSeries,
	syncSettings,
	syncSmartShelves,
	syncSpeedTests,
	syncWishlist,
} from "~/db/schema";
import {
	admitContentRevisions,
	recordRevisions,
	revisionHashes,
	revisionKey,
	revisionMapBytes,
	revisionMapsBetween,
} from "~/lib/book-revisions";
import {
	contentQuotaBytes,
	contentQuotaExceededResponse,
	contentUsage,
	fitPushToContentQuota,
	lockContentQuota,
} from "~/lib/content-quota";
import { catchUpCopies } from "~/lib/copy-revisions";
import { cors } from "~/lib/cors-middleware";
import { takenDownBookIds } from "~/lib/moderation/takedown";
import { type BookOrigin, originKey } from "~/lib/origin";
import { checkLimit } from "~/lib/rate-limit";
import { anchorsAtRowRevisions } from "~/lib/revision-remap";
import { requireAuth } from "~/lib/session-middleware";
import { settleBuddyReads } from "~/lib/social/buddy-reads";
import { admitMarkup, confineCopyImages } from "~/lib/sync-book-markup";
import { upsertSyncBooks, withFirstSittings } from "~/lib/sync-book-upsert";
import { tombstoneBookmarksOfDeletedBooks, upsertSyncBookmarks } from "~/lib/sync-bookmark-upsert";
import { withheldBookIds, withheldFrom } from "~/lib/sync-capability-gate";
import { upsertSyncCollectionBooks, upsertSyncCollections } from "~/lib/sync-collection-upsert";
import { upsertSyncGoals } from "~/lib/sync-goal-upsert";
import { upsertSyncSettings } from "~/lib/sync-settings-upsert";
import { upsertSyncSmartShelves } from "~/lib/sync-smart-shelf-upsert";
import { upsertSyncSpeedTests } from "~/lib/sync-speed-test-upsert";
import { upsertSyncWishlist } from "~/lib/sync-wishlist-upsert";

// Body size limits are enforced at the reverse proxy (Coolify/Traefik). The
// Content-Length header is client-controlled, so enforcing it in Node here
// would be defense theatre - see deployment docs for the proxy-level cap.
function enforceRateLimit(userId: string): Response | null {
	const { ok, retryAfter } = checkLimit(`sync:${userId}`, { max: 30, windowMs: 60_000 });
	if (ok) return null;
	return Response.json(
		{ error: "Too many requests" },
		{ status: 429, headers: retryAfter ? { "Retry-After": String(retryAfter) } : undefined },
	);
}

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

/** Rows not tied to any of `bookIds`; book-less rows (global glossary entries) included. */
function outsideBooks(column: AnyPgColumn, bookIds: string[]): SQL | undefined {
	if (bookIds.length === 0) return undefined;
	return or(isNull(column), notInArray(column, bookIds));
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

function withheldSummary(books: { bookId: string }[]) {
	const withheldBookIds = books.map((b) => b.bookId).sort();
	return { withheldBookCount: withheldBookIds.length, withheldBookIds };
}

function isHeldCopy(b: { originUserId: string; seriesId: string | null }, userId: string): boolean {
	return b.originUserId !== userId && b.seriesId === null;
}

/** Convert a Postgres Date to Unix ms */
function toMs(d: Date): number {
	return d.getTime();
}

/** Convert Unix ms to a Postgres Date */
function toDate(ms: number): Date {
	return new Date(ms);
}

/**
 * Margin under the client's tombstone watermark: a deletion stamped just before a
 * pull's clock reading can commit after that pull ran its query.
 */
const TOMBSTONE_SKEW_MS = 5 * 60_000;

type PulledBook = {
	bookId: string;
	contentRev: number;
	textRev: number;
	deleted: boolean;
	hasContent: boolean;
	seriesId: string | null;
	originUserId: string;
	originBookId: string;
};

/**
 * The maps from the revision the client holds to the row's, per book it holds
 * at an older one whose text changed since. A book behind a baseline has no
 * maps that lead there (an empty list): it is sent the text alone, which its
 * client aligns to its own or leaves.
 */
async function revisionCatchUpFor(
	exec: DbExecutor,
	held: readonly PulledBook[],
	haveRevs: ReadonlyMap<string, HaveRev>,
): Promise<Map<string, BookRevisionMap[]>> {
	const catchUp = new Map<string, BookRevisionMap[]>();
	for (const b of held) {
		const fromRev = haveRevs.get(b.bookId)?.rev ?? FIRST_CONTENT_REV;
		if (b.deleted || !b.hasContent || b.seriesId || b.contentRev <= fromRev) continue;
		if (!textChangedSince(b.textRev, fromRev)) continue;
		const maps = await revisionMapsBetween(exec, b, fromRev, b.contentRev);
		catchUp.set(
			b.bookId,
			(maps ?? []).map((runs, i) => ({ fromRev: fromRev + i, runs })),
		);
	}
	return catchUp;
}

/**
 * Books the client names a revision of by a hash the server has not recorded
 * for it: it holds another text under that number, so it counts as holding
 * none and no map is applied to it. A revision past the row's is the client's
 * own, not yet pushed, and is left alone.
 */
async function foreignTextIds(
	exec: DbExecutor,
	books: readonly PulledBook[],
	haveRevs: ReadonlyMap<string, HaveRev>,
): Promise<Set<string>> {
	const named = books.flatMap((book) => {
		const have = haveRevs.get(book.bookId);
		const hash = have?.hash;
		const holds = hash && !book.deleted && book.hasContent && !book.seriesId;
		return holds && have.rev <= book.contentRev ? [{ book, rev: have.rev, hash }] : [];
	});
	if (named.length === 0) return new Set();
	const recorded = await revisionHashes(
		exec,
		named.map((n) => n.book),
	);
	return new Set(
		named
			.filter(({ book, rev, hash }) => !recorded.get(revisionKey(book, rev))?.startsWith(hash))
			.map(({ book }) => book.bookId),
	);
}

/** Query all sync data for a user and return as SyncResponse (Unix ms timestamps).
 *  Books in `excludeContentFor` will have content/coverImage/chapters omitted.
 *  Session tombstones are listed only when `sessionTombstonesSince` is given,
 *  and then only those stamped after it. A book the `capabilities` cannot read
 *  is left out with everything that belongs to it. A book in `excludeContentFor`
 *  the client holds at a revision older than the row's text revision (`haveRevs`,
 *  else the first) comes with the row's text and the maps that lead there (none past a
 *  baseline), for a client that can take them in. Every read sees one snapshot, so text, maps and
 *  anchors are of one revision even while a push raises the book. */
function getUserSyncData(
	userId: string,
	excludeContentFor: Set<string> = new Set(),
	sessionTombstonesSince: number | null = null,
	capabilities: ReadonlySet<string> = new Set(),
	haveRevs: ReadonlyMap<string, HaveRev> = new Map(),
): Promise<SyncResponse> {
	return db.transaction(
		(tx) =>
			readUserSyncData(
				tx,
				userId,
				excludeContentFor,
				sessionTombstonesSince,
				capabilities,
				haveRevs,
			),
		{ isolationLevel: "repeatable read", accessMode: "read only" },
	);
}

/** The stored markup of each given book, by book id. */
async function markupsFor(
	tx: Tx,
	userId: string,
	books: readonly { bookId: string }[],
): Promise<Map<string, string>> {
	const markups = new Map<string, string>();
	if (books.length === 0) return markups;
	const rows = await tx
		.select({ bookId: syncBooks.bookId, markup: syncBooks.markup })
		.from(syncBooks)
		.where(
			and(
				eq(syncBooks.userId, userId),
				inArray(
					syncBooks.bookId,
					books.map((b) => b.bookId),
				),
				sql`${syncBooks.markup} IS NOT NULL`,
			),
		);
	for (const row of rows) {
		if (row.markup) markups.set(row.bookId, serializeBookMarkup(row.markup));
	}
	return markups;
}

async function readUserSyncData(
	tx: Tx,
	userId: string,
	excludeContentFor: Set<string>,
	sessionTombstonesSince: number | null,
	capabilities: ReadonlySet<string>,
	haveRevs: ReadonlyMap<string, HaveRev>,
): Promise<SyncResponse> {
	const asOf = Date.now();
	// Fetch metadata for all books (lightweight - no content columns)
	const metadataCols = {
		bookId: syncBooks.bookId,
		title: syncBooks.title,
		author: syncBooks.author,
		fileSize: syncBooks.fileSize,
		wordCount: syncBooks.wordCount,
		wordPosition: syncBooks.wordPosition,
		source: syncBooks.source,
		catalogId: syncBooks.catalogId,
		sourceUrl: syncBooks.sourceUrl,
		finishedAt: syncBooks.finishedAt,
		firstSittingAt: syncBooks.firstSittingAt,
		addedAt: syncBooks.addedAt,
		tokenizerVersion: syncBooks.tokenizerVersion,
		contentRev: syncBooks.contentRev,
		textRev: syncBooks.textRev,
		seriesId: syncBooks.seriesId,
		chapterIndex: syncBooks.chapterIndex,
		chapterSourceUrl: syncBooks.chapterSourceUrl,
		chapterStatus: syncBooks.chapterStatus,
		description: syncBooks.description,
		language: syncBooks.language,
		status: syncBooks.status,
		rating: syncBooks.rating,
		review: syncBooks.review,
		tags: syncBooks.tags,
		hideFromProfile: syncBooks.hideFromProfile,
		seriesName: syncBooks.seriesName,
		seriesIndex: syncBooks.seriesIndex,
		seriesUpdatedAt: syncBooks.seriesUpdatedAt,
		originUserId: syncBooks.originUserId,
		originBookId: syncBooks.originBookId,
		deleted: syncBooks.deleted,
		updatedAt: syncBooks.updatedAt,
		metadataUpdatedAt: syncBooks.metadataUpdatedAt,
		// Presence flag only. The content itself is fetched separately below, and
		// only for books the client says it doesn't have.
		hasContent: sql<boolean>`${syncBooks.content} IS NOT NULL`,
	};
	// One after the other: a transaction holds one connection.
	const allBooks = await tx
		.select(metadataCols)
		.from(syncBooks)
		.where(eq(syncBooks.userId, userId));
	const settingsRows = await tx.select().from(syncSettings).where(eq(syncSettings.userId, userId));
	const allHighlights = await tx
		.select()
		.from(syncHighlights)
		.where(eq(syncHighlights.userId, userId));
	const allGlossaryRows = await tx
		.select()
		.from(syncGlossaryEntries)
		.where(eq(syncGlossaryEntries.userId, userId));
	const seriesRows = await tx.select().from(syncSeries).where(eq(syncSeries.userId, userId));
	const allReadingSessionRows = await tx
		.select()
		.from(syncReadingSessions)
		.where(and(eq(syncReadingSessions.userId, userId), eq(syncReadingSessions.deleted, false)));
	const deletedSessionRows =
		sessionTombstonesSince === null
			? []
			: await tx
					.select({ sessionId: syncReadingSessions.sessionId })
					.from(syncReadingSessions)
					.where(
						and(
							eq(syncReadingSessions.userId, userId),
							eq(syncReadingSessions.deleted, true),
							gt(
								syncReadingSessions.updatedAt,
								toDate(Math.max(0, sessionTombstonesSince - TOMBSTONE_SKEW_MS)),
							),
						),
					);
	const allGoalRows = await tx
		.select()
		.from(syncReadingGoals)
		.where(eq(syncReadingGoals.userId, userId));
	const collectionRows = await tx
		.select()
		.from(syncCollections)
		.where(eq(syncCollections.userId, userId));
	const allCollectionBookRows = await tx
		.select()
		.from(syncCollectionBooks)
		.where(eq(syncCollectionBooks.userId, userId));
	const smartShelfRows = await tx
		.select()
		.from(syncSmartShelves)
		.where(eq(syncSmartShelves.userId, userId));
	const allBookmarkRows = await tx
		.select()
		.from(syncBookmarks)
		.where(eq(syncBookmarks.userId, userId));
	const wishlistRows = await tx.select().from(syncWishlist).where(eq(syncWishlist.userId, userId));
	const speedTestRows = await tx
		.select()
		.from(syncSpeedTests)
		.where(eq(syncSpeedTests.userId, userId));
	const usedBytes = await contentUsage(tx, userId);

	const withheld = withheldFrom(allBooks, capabilities);
	const readable = <T extends { bookId: string | null }>(rows: T[]) =>
		withheld.size === 0 ? rows : rows.filter((r) => r.bookId === null || !withheld.has(r.bookId));
	// A withheld book's deletion still reaches the client, as a tombstone that
	// says nothing about the content it cannot read.
	const withheldTombstones = allBooks.filter((b) => b.deleted && withheld.has(b.bookId));
	const withheldTombstoneIds = new Set(withheldTombstones.map((b) => b.bookId));
	const books = [...readable(allBooks), ...withheldTombstones];
	const highlights = readable(allHighlights);
	const glossaryRows = readable(allGlossaryRows);
	// A deleted book has no words left to misplace, and its sittings still count in stats.
	const readingSessionRows = allReadingSessionRows.filter(
		(r) => !withheld.has(r.bookId) || withheldTombstoneIds.has(r.bookId),
	);
	const goalRows = readable(allGoalRows);
	const collectionBookRows = readable(allCollectionBookRows);
	const bookmarkRows = readable(allBookmarkRows);

	const foreign = await foreignTextIds(
		tx,
		books.filter((b) => !withheld.has(b.bookId)),
		haveRevs,
	);
	const holds = (bookId: string) => excludeContentFor.has(bookId) && !foreign.has(bookId);
	const revisionCatchUp = capabilities.has(BOOK_REVISIONS_CAPABILITY)
		? await revisionCatchUpFor(
				tx,
				books.filter((b) => holds(b.bookId) && !withheld.has(b.bookId)),
				haveRevs,
			)
		: new Map<string, BookRevisionMap[]>();

	// Fetch content only for books the client doesn't have locally (or holds at
	// an older revision or as another text) and which aren't tombstoned
	const needContentIds = books
		.filter((b) => !b.deleted && (!holds(b.bookId) || revisionCatchUp.has(b.bookId)))
		.map((b) => b.bookId);

	const contentMap = new Map<
		string,
		{
			content: string | null;
			coverImage: string | null;
			chapters: string | null;
			linkRanges: string | null;
		}
	>();
	if (needContentIds.length > 0) {
		const contentRows = await tx
			.select({
				bookId: syncBooks.bookId,
				content: syncBooks.content,
				coverImage: syncBooks.coverImage,
				chapters: syncBooks.chapters,
				linkRanges: syncBooks.linkRanges,
			})
			.from(syncBooks)
			.where(and(eq(syncBooks.userId, userId), inArray(syncBooks.bookId, needContentIds)));
		for (const row of contentRows) {
			contentMap.set(row.bookId, row);
		}
	}
	const contentSent = new Set(needContentIds);
	const markups = capabilities.has(BOOK_FORMAT_CAPABILITY)
		? await markupsFor(
				tx,
				userId,
				// With the content, or alone to a holder at an older revision: an identity
				// revision changes only the markup, so no text comes for it to ride on.
				books.filter(
					(b) =>
						!b.deleted &&
						b.hasContent &&
						!withheld.has(b.bookId) &&
						(contentSent.has(b.bookId) ||
							(haveRevs.get(b.bookId)?.rev ?? FIRST_CONTENT_REV) < b.contentRev),
				),
			)
		: new Map<string, string>();

	return {
		// Withheld books included: a released client re-uploads the text of every
		// book missing here, and is withheld exactly those it has locally.
		// A held copy too, with text or not: its text comes from the owner's book,
		// so listing it keeps the client from re-uploading the book on every push.
		contentBookIds: allBooks
			.filter((b) => !b.deleted && (b.hasContent || isHeldCopy(b, userId)))
			.map((b) => b.bookId),
		...withheldSummary(
			allBooks.filter((b) => !b.deleted && b.hasContent && !b.seriesId && withheld.has(b.bookId)),
		),
		contentQuota: { usedBytes, quotaBytes: contentQuotaBytes() },
		books: books.map((b) => {
			const content = contentMap.get(b.bookId);
			const tombstoneOfWithheld = withheld.has(b.bookId);
			const revisionMaps = revisionCatchUp.get(b.bookId);
			return {
				bookId: b.bookId,
				title: b.title,
				author: b.author,
				fileSize: b.fileSize,
				wordCount: b.wordCount,
				wordPosition: b.wordPosition,
				source: b.source,
				catalogId: b.catalogId,
				sourceUrl: b.sourceUrl,
				finishedAt: b.finishedAt ? toMs(b.finishedAt) : null,
				firstSittingAt: b.firstSittingAt ? toMs(b.firstSittingAt) : null,
				addedAt: b.addedAt ? toMs(b.addedAt) : null,
				tokenizerVersion: tombstoneOfWithheld ? undefined : b.tokenizerVersion,
				contentRev: tombstoneOfWithheld ? undefined : b.contentRev,
				textRev: tombstoneOfWithheld ? undefined : b.textRev,
				seriesId: b.seriesId,
				chapterIndex: b.chapterIndex,
				chapterSourceUrl: b.chapterSourceUrl,
				chapterStatus: b.chapterStatus as "pending" | "fetched" | "locked" | "error",
				description: b.description,
				language: b.language,
				// Cast: PG `text` widens the column; the union is enforced by the Zod
				// enum on push and a CHECK constraint on the table.
				status: b.status as BookStatus | null,
				rating: b.rating,
				review: b.review,
				tags: b.tags,
				hideFromProfile: b.hideFromProfile,
				seriesName: b.seriesName,
				seriesIndex: b.seriesIndex,
				seriesUpdatedAt: b.seriesUpdatedAt ? toMs(b.seriesUpdatedAt) : null,
				originKey: originKey(b),
				...(b.originUserId !== userId && { isCopy: true }),
				deleted: b.deleted,
				...(content
					? {
							content: content.content,
							coverImage: content.coverImage,
							chapters: content.chapters,
							linkRanges: content.linkRanges,
							...(revisionMaps?.length ? { revisionMaps } : {}),
						}
					: {}),
				...(markups.has(b.bookId) ? { markup: markups.get(b.bookId) } : {}),
				updatedAt: toMs(b.updatedAt),
				metadataUpdatedAt: b.metadataUpdatedAt ? toMs(b.metadataUpdatedAt) : null,
			};
		}),
		// Cast: PG `text` columns widen enum fields to `string`; SyncSettings narrows
		// them to literal unions. Values originate from Zod-validated input on POST.
		settings: settingsRows[0]
			? ({
					...pick(settingsRows[0], SYNCED_SETTING_KEYS),
					updatedAt: toMs(settingsRows[0].updatedAt),
				} as SyncSettings)
			: null,
		highlights: highlights.map(
			(h) =>
				({
					highlightId: h.highlightId,
					bookId: h.bookId,
					startWord: h.startWord,
					startCharInWord: h.startCharInWord,
					endWord: h.endWord,
					endCharInWord: h.endCharInWord,
					color: h.color,
					note: h.note,
					text: h.text,
					deleted: h.deleted,
					anchorSnapped: h.anchorSnapped,
					createdAt: toMs(h.createdAt),
					updatedAt: toMs(h.updatedAt),
				}) as SyncPulledHighlight,
		),
		glossaryEntries: glossaryRows.map(
			(e) =>
				({
					entryId: e.entryId,
					bookId: e.bookId,
					label: e.label,
					notes: e.notes,
					color: e.color,
					hideMarker: e.hideMarker,
					deleted: e.deleted,
					createdAt: toMs(e.createdAt),
					updatedAt: toMs(e.updatedAt),
				}) as SyncGlossaryEntry,
		),
		series: seriesRows.map(
			(s) =>
				({
					seriesId: s.seriesId,
					title: s.title,
					author: s.author,
					coverImage: s.coverImage,
					description: s.description,
					sourceUrl: s.sourceUrl,
					tocUrl: s.tocUrl,
					provider: s.provider,
					lastCheckedAt: s.lastCheckedAt ? toMs(s.lastCheckedAt) : null,
					createdAt: toMs(s.createdAt),
					deleted: s.deleted,
					updatedAt: toMs(s.updatedAt),
				}) as SyncSeries,
		),
		readingSessions: readingSessionRows.map(
			(r) =>
				({
					sessionId: r.sessionId,
					bookId: r.bookId,
					mode: r.mode,
					startedAt: toMs(r.startedAt),
					endedAt: toMs(r.endedAt),
					durationMs: r.durationMs,
					wordsRead: r.wordsRead,
					startWord: r.startWord,
					endWord: r.endWord,
					furthestWord: r.furthestWord,
					wpmAvg: r.wpmAvg,
					fontSize: r.fontSize,
					segmentWpm: r.segmentWpm,
					updatedAt: toMs(r.updatedAt),
				}) as SyncReadingSession,
		),
		...(sessionTombstonesSince === null
			? {}
			: {
					deletedSessionIds: deletedSessionRows.map((r) => r.sessionId),
					deletedSessionIdsAsOf: asOf,
				}),
		readingGoals: goalRows.map(
			(g): SyncReadingGoal => ({
				goalId: g.goalId,
				bookId: g.bookId,
				mode: g.mode,
				status: g.status,
				startedAt: toMs(g.startedAt),
				startWord: g.startWord,
				planStartDate: g.planStartDate,
				planStartWord: g.planStartWord,
				targetDate: g.targetDate,
				dailyPercent: g.dailyPercent,
				dailyMinutes: g.dailyMinutes,
				carriedDaysMet: g.carriedDaysMet,
				completedAt: g.completedAt ? toMs(g.completedAt) : null,
				reminderTime: g.reminderTime,
				deleted: g.deleted,
				createdAt: toMs(g.createdAt),
				updatedAt: toMs(g.updatedAt),
			}),
		),
		collections: collectionRows.map(
			(c): SyncCollection => ({
				collectionId: c.collectionId,
				name: c.name,
				sortOrder: c.sortOrder,
				ordered: c.ordered,
				seriesKey: c.seriesKey,
				view: c.view,
				deleted: c.deleted,
				createdAt: toMs(c.createdAt),
				updatedAt: toMs(c.updatedAt),
			}),
		),
		collectionBooks: collectionBookRows.map(
			(m): SyncCollectionBook => ({
				collectionId: m.collectionId,
				bookId: m.bookId,
				seriesIndex: m.seriesIndex,
				position: m.position,
				deleted: m.deleted,
				updatedAt: toMs(m.updatedAt),
			}),
		),
		smartShelves: smartShelfRows.map(
			(s): SyncSmartShelf => ({
				shelfId: s.shelfId,
				name: s.name,
				conditions: s.conditions,
				pinned: s.pinned,
				sortOrder: s.sortOrder,
				view: s.view,
				deleted: s.deleted,
				createdAt: toMs(s.createdAt),
				updatedAt: toMs(s.updatedAt),
			}),
		),
		bookmarks: bookmarkRows.map(
			(b): SyncPulledBookmark => ({
				bookmarkId: b.bookmarkId,
				bookId: b.bookId,
				word: b.word,
				label: b.label,
				deleted: b.deleted,
				anchorSnapped: b.anchorSnapped,
				createdAt: toMs(b.createdAt),
				updatedAt: toMs(b.updatedAt),
			}),
		),
		wishlist: wishlistRows.map(
			(w): SyncWishlistItem => ({
				itemId: w.itemId,
				kind: w.kind,
				ref: w.ref,
				title: w.title,
				author: w.author,
				coverUrl: w.coverUrl,
				deleted: w.deleted,
				createdAt: toMs(w.createdAt),
				updatedAt: toMs(w.updatedAt),
			}),
		),
		speedTests: speedTestRows.map(
			(t): SyncSpeedTest => ({
				testId: t.testId,
				readingWpm: t.readingWpm,
				rsvpWpm: t.rsvpWpm,
				passageId: t.passageId,
				deleted: t.deleted,
				createdAt: toMs(t.createdAt),
				updatedAt: toMs(t.updatedAt),
			}),
		),
	};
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
				const limited = enforceRateLimit(userId);
				if (limited) return limited;
				// Client sends bookIds it already has via header (avoids URL length limits with many books)
				const haveHeader = request.headers.get("x-sync-have") ?? "";
				const haveIds = new Set(haveHeader.split(",").filter(Boolean));
				// Absent from older clients, which get no tombstones at all.
				const sinceParam = new URL(request.url).searchParams.get("sessionTombstonesSince");
				const since = sinceParam === null ? Number.NaN : Number(sinceParam);
				const capabilities = parseSyncCapabilities(request.headers.get(SYNC_CAPABILITIES_HEADER));
				try {
					await db.transaction((tx) =>
						catchUpCopies(tx, userId, capabilities.has(BOOK_REVISIONS_CAPABILITY)),
					);
				} catch (err) {
					console.error("sync: copy catch-up failed", err);
				}
				const data = await getUserSyncData(
					userId,
					haveIds,
					Number.isSafeInteger(since) && since >= 0 ? since : null,
					capabilities,
					parseHaveRevs(request.headers.get(SYNC_HAVE_REVS_HEADER)),
				);
				return Response.json({
					...data,
					serverTime: Date.now(),
					serverCapabilities: [...SERVER_SYNC_CAPABILITIES],
				} satisfies SyncResponse);
			},

			// -----------------------------------------------------------------
			// POST /api/sync - push full snapshot, return merged state
			// -----------------------------------------------------------------
			POST: async ({ request, context }) => {
				const userId = context.user.id;
				const limited = enforceRateLimit(userId);
				if (limited) return limited;

				const body = await request.json();

				// Validate input
				const parsed = SyncPushSchema.safeParse(body);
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
							highlights: payload.highlights.filter((h) => !takenDown.has(h.bookId)),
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
					const glossaryEntries = payload.glossaryEntries.filter(
						(e) => e.bookId === null || e.bookId === undefined || !takenDown.has(e.bookId),
					);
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

						// Mark server-only highlights as deleted
						const pushIds = highlights.map((h) => h.highlightId);
						await tx
							.update(syncHighlights)
							.set({ deleted: true, updatedAt: new Date() })
							.where(
								and(
									eq(syncHighlights.userId, userId),
									eq(syncHighlights.deleted, false),
									notInArray(syncHighlights.highlightId, pushIds),
									outsideBooks(syncHighlights.bookId, highlightsUnknownFor),
								),
							);
					} else {
						// Client sent no highlights - mark all as deleted
						await tx
							.update(syncHighlights)
							.set({ deleted: true, updatedAt: new Date() })
							.where(
								and(
									eq(syncHighlights.userId, userId),
									eq(syncHighlights.deleted, false),
									outsideBooks(syncHighlights.bookId, highlightsUnknownFor),
								),
							);
					}

					// --- Glossary entries: batched upsert + tombstone missing ---
					if (glossaryEntries.length > 0) {
						await tx
							.insert(syncGlossaryEntries)
							.values(
								glossaryEntries.map((e) => ({
									userId,
									entryId: e.entryId,
									bookId: e.bookId,
									label: e.label,
									notes: e.notes,
									color: e.color,
									hideMarker: e.hideMarker,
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
									deleted: sql`excluded.deleted`,
									updatedAt: sql`excluded.updated_at`,
								},
								...notOlderForBooks("sync_glossary_entries", withheld),
							});

						const pushIds = glossaryEntries.map((e) => e.entryId);
						await tx
							.update(syncGlossaryEntries)
							.set({ deleted: true, updatedAt: new Date() })
							.where(
								and(
									eq(syncGlossaryEntries.userId, userId),
									eq(syncGlossaryEntries.deleted, false),
									notInArray(syncGlossaryEntries.entryId, pushIds),
									outsideBooks(syncGlossaryEntries.bookId, withheld),
								),
							);
					} else {
						await tx
							.update(syncGlossaryEntries)
							.set({ deleted: true, updatedAt: new Date() })
							.where(
								and(
									eq(syncGlossaryEntries.userId, userId),
									eq(syncGlossaryEntries.deleted, false),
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
					if (payload.collections) {
						await upsertSyncCollections(tx, userId, payload.collections);
					}
					if (payload.collectionBooks) {
						await upsertSyncCollectionBooks(tx, userId, payload.collectionBooks);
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
					// Absent from clients that pre-date the wishlist: nothing to merge.
					if (payload.wishlist) {
						await upsertSyncWishlist(tx, userId, payload.wishlist);
					}
					// Absent from older clients and with stats sync off: nothing to merge.
					if (payload.speedTests) {
						await upsertSyncSpeedTests(tx, userId, payload.speedTests);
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
						...(recorded.some((r) => r.fromRev !== r.rev) && {
							admittedRevisions: recorded
								.filter((r) => r.fromRev !== r.rev)
								.map((r) => ({ bookId: r.bookId, contentRev: r.rev })),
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
					stamps.refusedRevisions !== undefined ||
					stamps.admittedRevisions !== undefined;

				try {
					await settleBuddyReads(
						userId,
						payload.books.map((b) => b.bookId),
					);
				} catch (err) {
					console.error("sync: buddy-read settle failed", err);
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
