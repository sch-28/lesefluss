import {
	BOOK_FORMAT_CAPABILITY,
	BOOK_REVISIONS_CAPABILITY,
	type BookRevisionMap,
	type BookStatus,
	bookPictureKey,
	FIRST_CONTENT_REV,
	glossaryPictureKey,
	type HavePictures,
	type HaveRev,
	ORIGINAL_FORMATS_V2_CAPABILITY,
	originalFormatFor,
	type PageOptions,
	PICTURES_CAPABILITY,
	parseHavePictures,
	parseHaveRevs,
	parseSyncCapabilities,
	pick,
	pictureFingerprint,
	SERVER_SYNC_CAPABILITIES,
	SYNC_CAPABILITIES_HEADER,
	SYNCED_SETTING_KEYS,
	type SyncCollection,
	type SyncCollectionBook,
	type SyncCollectionEntry,
	type SyncConnector,
	type SyncCustomTheme,
	type SyncGlossaryEntry,
	type SyncPulledBookmark,
	type SyncPulledHighlight,
	type SyncReadingGoal,
	type SyncReadingSession,
	type SyncResponse,
	type SyncResponseBook,
	type SyncSavedMix,
	type SyncSeries,
	type SyncSettings,
	type SyncSmartShelf,
	type SyncSpeedTest,
	type SyncWishlistItem,
	serializeBookMarkup,
	textChangedSince,
} from "@lesefluss/core";
import { and, eq, gt, inArray, sql } from "drizzle-orm";
import { type DbExecutor, db, type Tx } from "~/db";
import {
	syncBookmarks,
	syncBooks,
	syncCollectionBooks,
	syncCollectionEntries,
	syncCollections,
	syncConnectors,
	syncCustomThemes,
	syncGlossaryEntries,
	syncHighlights,
	syncReadingGoals,
	syncReadingSessions,
	syncSavedMixes,
	syncSeries,
	syncSettings,
	syncSmartShelves,
	syncSpeedTests,
	syncWishlist,
} from "~/db/schema";
import { revisionHashes, revisionKey, revisionMapsBetween } from "~/lib/book-revisions";
import { contentQuotaBytes, contentUsage } from "~/lib/content-quota";
import { catchUpCopies } from "~/lib/copy-revisions";
import { originKey } from "~/lib/origin";
import { textOriginalUsage } from "~/lib/originals/usage";
import { checkLimit } from "~/lib/rate-limit";
import { type StorageCopyPlace, storageCopyPlaces } from "~/lib/social/page-book-copy";
import { withheldFrom } from "~/lib/sync-capability-gate";

/** The one budget every pull and push of an account shares. */
export function enforceSyncRateLimit(userId: string): Response | null {
	const { ok, retryAfter } = checkLimit(`sync:${userId}`, { max: 30, windowMs: 60_000 });
	if (ok) return null;
	return Response.json(
		{ error: "Too many requests" },
		{ status: 429, headers: retryAfter ? { "Retry-After": String(retryAfter) } : undefined },
	);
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
	havePictures: HavePictures | null = null,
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
				havePictures,
			),
		{ isolationLevel: "repeatable read", accessMode: "read only" },
	);
}

/** The stored markup of each given book, with its Contents, by book id. */
async function markupsFor(
	tx: Tx,
	userId: string,
	books: readonly { bookId: string }[],
): Promise<Map<string, { markup: string; chapters: string | null }>> {
	const markups = new Map<string, { markup: string; chapters: string | null }>();
	if (books.length === 0) return markups;
	const rows = await tx
		.select({ bookId: syncBooks.bookId, markup: syncBooks.markup, chapters: syncBooks.chapters })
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
		if (row.markup)
			markups.set(row.bookId, {
				markup: serializeBookMarkup(row.markup),
				chapters: row.chapters,
			});
	}
	return markups;
}

/**
 * A book's markup for the pull. Sent without the text, to a holder at an older revision, it
 * carries the Contents too: an identity revision can rebuild them, and they otherwise ride
 * only on the text.
 */
function markupFields(
	stored: { markup: string; chapters: string | null } | undefined,
	withContent: boolean,
): { markup?: string; chapters?: string | null } {
	if (!stored) return {};
	return withContent ? { markup: stored.markup } : stored;
}

/** A copy's place is its origin owner's (`storageCopyPlaces`), never one stored on the copy. */
function storagePlaceFields(
	b: {
		bookId: string;
		originUserId: string;
		sourceConnectorId: string | null;
		sourcePath: string | null;
		placeUpdatedAt: Date | null;
	},
	userId: string,
	storagePlaces: ReadonlyMap<string, StorageCopyPlace>,
): Pick<
	SyncResponseBook,
	| "sourceConnectorId"
	| "sourcePath"
	| "sourceConnectorLabel"
	| "sourceOwnerId"
	| "sourcePlaceWithheld"
	| "placeUpdatedAt"
> {
	if (b.originUserId !== userId) return storagePlaces.get(b.bookId) ?? {};
	// A moved-out place reaches other devices as its revision with no pair.
	const revision = b.placeUpdatedAt ? { placeUpdatedAt: toMs(b.placeUpdatedAt) } : {};
	return b.sourceConnectorId && b.sourcePath
		? { sourceConnectorId: b.sourceConnectorId, sourcePath: b.sourcePath, ...revision }
		: revision;
}

async function readUserSyncData(
	tx: Tx,
	userId: string,
	excludeContentFor: Set<string>,
	sessionTombstonesSince: number | null,
	capabilities: ReadonlySet<string>,
	haveRevs: ReadonlyMap<string, HaveRev>,
	havePictures: HavePictures | null,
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
		sourceConnectorId: syncBooks.sourceConnectorId,
		sourcePath: syncBooks.sourcePath,
		placeUpdatedAt: syncBooks.placeUpdatedAt,
		finishedAt: syncBooks.finishedAt,
		finishedUpdatedAt: syncBooks.finishedUpdatedAt,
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
		seriesVolume: syncBooks.seriesVolume,
		seriesUpdatedAt: syncBooks.seriesUpdatedAt,
		originUserId: syncBooks.originUserId,
		originBookId: syncBooks.originBookId,
		deleted: syncBooks.deleted,
		updatedAt: syncBooks.updatedAt,
		metadataUpdatedAt: syncBooks.metadataUpdatedAt,
		positionUnit: syncBooks.positionUnit,
		sourceSha256: syncBooks.sourceSha256,
		originalFormat: syncBooks.originalFormat,
		pageOptions: syncBooks.pageOptions,
		pageOptionsUpdatedAt: syncBooks.pageOptionsUpdatedAt,
		customCover: syncBooks.customCover,
		customCoverUpdatedAt: syncBooks.customCoverUpdatedAt,
		mergedInto: syncBooks.mergedInto,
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
	const collectionEntryRows = await tx
		.select()
		.from(syncCollectionEntries)
		.where(eq(syncCollectionEntries.userId, userId));
	const smartShelfRows = await tx
		.select()
		.from(syncSmartShelves)
		.where(eq(syncSmartShelves.userId, userId));
	const allBookmarkRows = await tx
		.select()
		.from(syncBookmarks)
		.where(eq(syncBookmarks.userId, userId));
	const wishlistRows = await tx.select().from(syncWishlist).where(eq(syncWishlist.userId, userId));
	const customThemeRows = await tx
		.select()
		.from(syncCustomThemes)
		.where(eq(syncCustomThemes.userId, userId));
	const savedMixRows = await tx
		.select()
		.from(syncSavedMixes)
		.where(eq(syncSavedMixes.userId, userId));
	const connectorRows = await tx
		.select()
		.from(syncConnectors)
		.where(eq(syncConnectors.userId, userId));
	const speedTestRows = await tx
		.select()
		.from(syncSpeedTests)
		.where(eq(syncSpeedTests.userId, userId));
	const usedBytes = await contentUsage(tx, userId);
	const yieldingBytes = await textOriginalUsage(tx, userId);
	const storagePlaces = await storageCopyPlaces(tx, userId, new Date(asOf));

	const withheld = withheldFrom(allBooks, capabilities, { viewerId: userId, storagePlaces });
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
		: new Map<string, { markup: string; chapters: string | null }>();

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
		contentQuota: { usedBytes, quotaBytes: contentQuotaBytes(), yieldingBytes },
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
				...(tombstoneOfWithheld ? {} : storagePlaceFields(b, userId, storagePlaces)),
				finishedAt: b.finishedAt ? toMs(b.finishedAt) : null,
				finishedUpdatedAt: b.finishedUpdatedAt ? toMs(b.finishedUpdatedAt) : null,
				firstSittingAt: b.firstSittingAt ? toMs(b.firstSittingAt) : null,
				addedAt: b.addedAt ? toMs(b.addedAt) : null,
				tokenizerVersion: tombstoneOfWithheld ? undefined : b.tokenizerVersion,
				contentRev: tombstoneOfWithheld ? undefined : b.contentRev,
				textRev: tombstoneOfWithheld ? undefined : b.textRev,
				...(!tombstoneOfWithheld &&
					pageBookFields(b, capabilities.has(ORIGINAL_FORMATS_V2_CAPABILITY))),
				...(!tombstoneOfWithheld && b.mergedInto && { mergedInto: b.mergedInto }),
				...(!tombstoneOfWithheld && customCoverFields(b, havePictures)),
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
				seriesVolume: b.seriesVolume,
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
				...markupFields(markups.get(b.bookId), content !== undefined),
				updatedAt: toMs(b.updatedAt),
				metadataUpdatedAt: b.metadataUpdatedAt ? toMs(b.metadataUpdatedAt) : null,
			};
		}),
		// Cast: PG `text` columns widen enum fields to `string`; SyncSettings narrows
		// them to literal unions. Values originate from Zod-validated input on POST.
		settings: settingsRows[0]
			? ({
					...pick(settingsRows[0], SYNCED_SETTING_KEYS),
					ambienceMix: settingsRows[0].ambienceMix ?? undefined,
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
					...glossaryImageField(e, havePictures),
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
				display: c.display,
				description: c.description,
				coverBookId: c.coverBookId,
				coverImage: c.coverImage,
				sourceConnectorId: c.sourceConnectorId,
				sourcePath: c.sourcePath,
				watched: c.watched,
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
		collectionEntries: collectionEntryRows.map(
			(e): SyncCollectionEntry => ({
				entryId: e.entryId,
				collectionId: e.collectionId,
				title: e.title,
				author: e.author,
				bookSeriesName: e.bookSeriesName,
				bookSeriesNumber: e.bookSeriesNumber,
				bookSeriesVolume: e.bookSeriesVolume,
				seriesIndex: e.seriesIndex,
				position: e.position,
				sourceSha256: e.sourceSha256,
				linkedBookId: e.linkedBookId,
				deleted: e.deleted,
				createdAt: toMs(e.createdAt),
				updatedAt: toMs(e.updatedAt),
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
		connectors: connectorRows.map(
			(c): SyncConnector => ({
				connectorId: c.connectorId,
				kind: c.kind,
				label: c.label,
				displayHost: c.displayHost,
				plainHttp: c.plainHttp,
				deleted: c.deleted,
				createdAt: toMs(c.createdAt),
				updatedAt: toMs(c.updatedAt),
				...(c.sharedBy
					? {
							sharedBy: c.sharedBy,
							sharedByConnectorId: c.sharedByConnectorId,
							sharedByName: c.sharedByName,
						}
					: {}),
			}),
		),
		customThemes: customThemeRows.map(
			(t): SyncCustomTheme => ({
				themeId: t.themeId,
				name: t.name,
				mode: t.mode,
				colors: {
					background: t.background,
					foreground: t.foreground,
					surface: t.surface,
					accent: t.accent,
				},
				deleted: t.deleted,
				createdAt: toMs(t.createdAt),
				updatedAt: toMs(t.updatedAt),
			}),
		),
		savedMixes: savedMixRows.map(
			(m): SyncSavedMix => ({
				mixId: m.mixId,
				name: m.name,
				mix: m.mix,
				deleted: m.deleted,
				createdAt: toMs(m.createdAt),
				updatedAt: toMs(m.updatedAt),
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

/**
 * The answer to a pull. A client names the books it holds (`haveIds`) and the
 * revisions it holds them at (`haveRevs`, the `SYNC_HAVE_REVS_HEADER` format)
 * and its picked pictures (`havePictures`, `SYNC_HAVE_PICTURES_HEADER`)
 * in the GET headers, or in the body of POST /api/sync/pull when the lists
 * outgrow a header.
 */
export async function answerPull(
	userId: string,
	request: Request,
	haveIds: Set<string>,
	haveRevs: string | null,
	havePictures: string | null = null,
): Promise<Response> {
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
		parseHaveRevs(haveRevs),
		capabilities.has(PICTURES_CAPABILITY) ? parseHavePictures(havePictures) : null,
	);
	return Response.json({
		...data,
		serverTime: Date.now(),
		serverCapabilities: [...SERVER_SYNC_CAPABILITIES],
	} satisfies SyncResponse);
}

/**
 * Absent until a reader picks a cover, so an untouched book costs the pull
 * nothing, and absent too when the client holds this revision already or
 * reads no pictures (`havePictures` null).
 */
function customCoverFields(
	b: { bookId: string; customCover: string | null; customCoverUpdatedAt: Date | null },
	havePictures: HavePictures | null,
): Pick<SyncResponseBook, "customCover" | "customCoverUpdatedAt"> {
	if (!havePictures) return {};
	// A null stamp tells a client that listed a cover the server lacks to push it;
	// leaving the fields out would read as "held".
	if (!b.customCoverUpdatedAt)
		return havePictures.has(bookPictureKey(b.bookId)) ? { customCoverUpdatedAt: null } : {};
	const rev = toMs(b.customCoverUpdatedAt);
	if (havePictures.get(bookPictureKey(b.bookId)) === String(rev)) return {};
	return { customCover: b.customCover, customCoverUpdatedAt: rev };
}

/** Absent when the client holds the same picture: an absent image keeps the client's. */
function glossaryImageField(
	e: { entryId: string; image: string | null },
	havePictures: HavePictures | null,
): Pick<SyncGlossaryEntry, "image"> {
	if (!havePictures) return {};
	const held = havePictures.get(glossaryPictureKey(e.entryId));
	if (e.image && held !== undefined && held === pictureFingerprint(e.image)) return {};
	return { image: e.image };
}

/**
 * Narrows PG `text` back to the unions Zod enforces on push; a stray value
 * reads as the safe default, and an original format the client would refuse
 * (`readsAllFormats` false) as none.
 */
function pageBookFields(
	b: {
		positionUnit: string;
		sourceSha256: string | null;
		originalFormat: string | null;
		pageOptions: PageOptions | null;
		pageOptionsUpdatedAt: Date | null;
	},
	readsAllFormats: boolean,
): Pick<
	SyncResponseBook,
	"positionUnit" | "sourceSha256" | "originalFormat" | "pageOptions" | "pageOptionsUpdatedAt"
> {
	return {
		positionUnit: b.positionUnit === "page" ? "page" : "word",
		sourceSha256: b.sourceSha256,
		originalFormat: originalFormatFor(b.originalFormat, readsAllFormats),
		pageOptions: b.pageOptions,
		pageOptionsUpdatedAt: b.pageOptionsUpdatedAt ? toMs(b.pageOptionsUpdatedAt) : null,
	};
}
