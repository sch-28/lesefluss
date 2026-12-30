import {
	ambienceLayers,
	DeletedSessionIdsSchema,
	FIRST_CONTENT_REV,
	isAmbienceMixJson,
	parseAmbienceMix,
	pick,
	revisionContentHash,
	SYNCED_SETTING_KEYS,
	type SyncBook,
	type SyncReadingGoal,
	SyncReadingGoalSchema,
	SyncReadingSessionSchema,
	type SyncResponse,
	type SyncResponseBook,
	type SyncSettings,
	wordPos,
} from "@lesefluss/core";
import { log } from "../../utils/log";
import { redactLocator } from "../../utils/redact";
import { ambience } from "../ambience/ambience";
import { deleteConnectorConfig } from "../connectors/secrets";
import { normalizeIncomingCover } from "../covers/shrink-legacy-covers";
import {
	bookKeys,
	customThemeKeys,
	glossaryKeys,
	readingSessionKeys,
	savedMixKeys,
	serialKeys,
	settingsKeys,
	statsKeys,
} from "../db/hooks/query-keys";
import { queries } from "../db/queries";
import { rememberSkippedSources, type SourcePair } from "../db/queries/books";
import { handOverOriginalUpload } from "../db/queries/original-uploads";
import { carryPageBookInto, isMergeable } from "../db/queries/page-books";
import type { Book, ReadingGoal, ReadingSession, Settings } from "../db/schema";
import { requestReminderSync } from "../goal-reminders";
import { reportMissedPosition } from "../position-revisions";
import { queryClient } from "../query-client";
import { notifySessionsDeleted } from "../reading-sessions/deleted";
import { scheduleCollectionReconcile } from "../series-collections";
import { errorMessage, reportEvent } from "../telemetry";
import { buildBookMergeUpdate, finishToAdopt, positionPastText } from "./book-merge";
import { buildBookmarkMerge } from "./bookmark-sync";
import { buildCollectionEntryMerge, buildCollectionMerge } from "./collection-sync";
import { buildConnectorMerge } from "./connector-sync";
import { buildCustomThemeMerge } from "./custom-theme-sync";
import type { MergedLists } from "./merged-lists";
import { takeInRevisions, withoutBooks } from "./revision-intake";
import { buildSavedMixMerge } from "./saved-mix-sync";
import { markServerSettingsAdopted, setSessionTombstoneWatermark } from "./session";
import { buildSmartShelfMerge } from "./smart-shelf-sync";
import { buildSpeedTestMerge } from "./speed-test-sync";
import { buildWishlistMerge } from "./wishlist-sync";

export function shouldAdoptServerSettings(
	server: Pick<SyncSettings, "updatedAt">,
	local: Pick<Settings, "updatedAt">,
	isFirstPull: boolean,
): boolean {
	return isFirstPull || server.updatedAt > local.updatedAt;
}

const hasSounds = (mix: string | null | undefined) =>
	ambienceLayers(parseAmbienceMix(mix)).length > 0;

export async function adoptServerSettings(settings: SyncSettings): Promise<void> {
	const ambienceMix = isAmbienceMixJson(settings.ambienceMix) ? settings.ambienceMix : undefined;
	// A mix only this device has makes its row the newer one, so the next push carries it.
	const own = (await queries.getSettings()).ambienceMix;
	const keepsOwnMix = !ambienceMix && own !== null;
	// An empty mix shows as stopped, so one with sounds arriving after it must not start on its own.
	const isStopped = ambienceMix !== undefined && !(hasSounds(own) && hasSounds(ambienceMix));
	if (ambienceMix !== undefined && ambienceMix !== own) ambience.keepPlaying(ambienceMix);
	await queries.saveSettings(
		{
			...pick(settings, SYNCED_SETTING_KEYS),
			ambienceMix,
			...(isStopped && { ambienceOn: false }),
		},
		keepsOwnMix ? settings.updatedAt + 1 : settings.updatedAt,
	);
}

/**
 * A device that updated to a version with ambient sound already holds the account's revision, so
 * the merge alone would leave the mix another device made behind until the next settings change.
 */
async function adoptFirstMix(server: SyncSettings, local: Settings): Promise<boolean> {
	if (local.ambienceMix != null || !isAmbienceMixJson(server.ambienceMix)) return false;
	await queries.adoptUnsetAmbienceMix(server.ambienceMix);
	return true;
}

function goalFromSync(g: SyncReadingGoal): ReadingGoal {
	return {
		id: g.goalId,
		bookId: g.bookId,
		mode: g.mode,
		status: g.status,
		startedAt: g.startedAt,
		startWord: wordPos(g.startWord),
		planStartDate: g.planStartDate,
		planStartWord: wordPos(g.planStartWord),
		targetDate: g.targetDate,
		dailyPercent: g.dailyPercent,
		// A server row from before it dropped minutes on a legacy switch off pace can still carry them.
		dailyMinutes: g.mode === "pace" ? (g.dailyMinutes ?? null) : null,
		carriedDaysMet: g.carriedDaysMet,
		completedAt: g.completedAt,
		reminderTime: g.reminderTime,
		deleted: g.deleted,
		createdAt: g.createdAt,
		updatedAt: g.updatedAt,
	};
}

/**
 * Last-write-wins per goal, a delete included: a server tombstone at least as
 * new as the local row removes it, and a local edit made after a delete
 * elsewhere survives to be pushed. Live goals for books this device does not
 * hold are skipped. Pure so the rules can be tested without a database.
 */
export function buildGoalMerge(
	local: ReadingGoal[],
	server: unknown[],
	liveBookIds: ReadonlySet<string>,
): { upserts: ReadingGoal[]; deletes: string[]; rejected: number } {
	const localById = new Map(local.map((g) => [g.id, g]));
	const upserts: ReadingGoal[] = [];
	const deletes: string[] = [];
	let rejected = 0;
	for (const raw of server) {
		const parsed = SyncReadingGoalSchema.safeParse(raw);
		if (!parsed.success) {
			rejected++;
			continue;
		}
		const goal = parsed.data;
		const mine = localById.get(goal.goalId);
		if (goal.deleted) {
			if (mine && goal.updatedAt >= mine.updatedAt) deletes.push(goal.goalId);
			continue;
		}
		if (mine && goal.updatedAt <= mine.updatedAt) continue;
		if (!liveBookIds.has(goal.bookId)) continue;
		upserts.push(goalFromSync(goal));
	}
	return { upserts, deletes, rejected };
}

/**
 * The local `lastRead` a server row implies: when its position last moved, if
 * it was ever read. `lastRead` itself never syncs, so without this a device
 * that pulls a library has no recent order and nothing to auto-open.
 */
export function seededLastRead(
	serverBook: Pick<SyncBook, "wordPosition" | "updatedAt">,
): number | null {
	return serverBook.wordPosition > 0 ? serverBook.updatedAt : null;
}

/** Backfills rows pulled before `seededLastRead` existed. */
export function lastReadBackfill(
	local: Pick<Book, "lastRead">,
	serverBook: Pick<SyncBook, "wordPosition" | "updatedAt">,
	merge: ReturnType<typeof buildBookMergeUpdate>,
): number | null {
	if (local.lastRead != null || merge?.lastRead != null) return null;
	return seededLastRead(serverBook);
}

/** Known only past the first revision, where a push has to name the text it counts words in. */
function contentHashOf(serverBook: SyncResponseBook): string | null {
	if ((serverBook.contentRev ?? FIRST_CONTENT_REV) === FIRST_CONTENT_REV) return null;
	if (serverBook.contentHash) return serverBook.contentHash;
	return serverBook.content
		? revisionContentHash(serverBook.content, serverBook.tokenizerVersion)
		: null;
}

/**
 * A page book another device merged away may hold reading done here since: it
 * moves to the kept book under the merge's own rule before the row goes. A pair
 * the rule refuses is deleted as any tombstone; a carry that throws or loses a
 * race keeps the merged-away book for the next pull.
 */
async function deleteMergedAway(merged: readonly { id: string; into: string }[]): Promise<void> {
	for (const { id, into } of merged) {
		const before = await queries.getBook(id);
		let carried: boolean;
		try {
			carried = await carryPageBookInto(into, id, { mergedElsewhere: true });
		} catch (err) {
			log.error("sync", `pull: carrying merged ${id} into ${into} failed: ${errorMessage(err)}`);
			reportEvent("pull_merge_carry_failed");
			continue;
		}
		const [keep, after] = await Promise.all([queries.getBook(into), queries.getBook(id)]);
		if (!after || after.updatedAt !== before?.updatedAt) continue;
		if (!carried && keep && isMergeable(keep, after)) continue;
		await handOverOriginalUpload(id, into);
		await queries.hardDeleteBook(id);
	}
}

export function buildBookRowFromServer(
	serverBook: SyncResponseBook,
	chapterStatus: NonNullable<Book["chapterStatus"]>,
): Book {
	return {
		id: serverBook.bookId,
		title: serverBook.title,
		author: serverBook.author ?? null,
		fileFormat: "txt",
		filePath: null,
		originalSha256: null,
		originalFormat: serverBook.originalFormat ?? null,
		positionUnit: serverBook.positionUnit ?? "word",
		sourceSha256: serverBook.sourceSha256 ?? null,
		sourceSize: null,
		sourceReplaced: false,
		mergedInto: null,
		pageOptions: serverBook.pageOptions ? JSON.stringify(serverBook.pageOptions) : null,
		pageOptionsUpdatedAt: serverBook.pageOptionsUpdatedAt ?? 0,
		// Without its picture the stamp would claim one this device never got.
		customCoverUpdatedAt:
			serverBook.customCover === undefined ? 0 : (serverBook.customCoverUpdatedAt ?? 0),
		importerVersion: null,
		upgradeImporterVersion: null,
		size: serverBook.fileSize ?? 0,
		wordPosition: wordPos(serverBook.wordPosition),
		wordCount: serverBook.wordCount ?? 0,
		isActive: false,
		// A row pushed before `addedAt` travelled carries no add date, and the row
		// revision is the closest thing the server holds to one.
		addedAt: serverBook.addedAt ?? serverBook.updatedAt,
		updatedAt: serverBook.updatedAt,
		// A server row written by a client that pre-dates the column has no
		// metadata stamp; fall back to the row revision.
		metadataUpdatedAt: serverBook.metadataUpdatedAt ?? serverBook.updatedAt,
		lastRead: seededLastRead(serverBook),
		finishedAt: serverBook.finishedAt ?? null,
		finishedUpdatedAt: serverBook.finishedUpdatedAt ?? 0,
		firstSittingAt: serverBook.firstSittingAt ?? null,
		tokenizerVersion: serverBook.tokenizerVersion ?? 1,
		contentRev: serverBook.contentRev ?? FIRST_CONTENT_REV,
		contentHash: contentHashOf(serverBook),
		description: serverBook.description ?? null,
		language: serverBook.language ?? null,
		status: serverBook.status ?? null,
		rating: serverBook.rating ?? null,
		review: serverBook.review ?? null,
		tags: serverBook.tags ?? null,
		hideFromProfile: serverBook.hideFromProfile ?? false,
		seriesName: serverBook.seriesName ?? null,
		seriesIndex: serverBook.seriesIndex ?? null,
		seriesVolume: serverBook.seriesVolume ?? null,
		seriesUpdatedAt: serverBook.seriesUpdatedAt ?? 0,
		originKey: serverBook.originKey ?? null,
		isCopy: serverBook.isCopy ?? false,
		source: serverBook.source ?? null,
		catalogId: serverBook.catalogId ?? null,
		sourceUrl: serverBook.sourceUrl ?? null,
		...ownPlaceOf(serverBook),
		...copyPlaceOf(serverBook),
		deleted: false,
		seriesId: serverBook.seriesId ?? null,
		chapterIndex: serverBook.chapterIndex ?? null,
		chapterSourceUrl: serverBook.chapterSourceUrl ?? null,
		chapterStatus,
		chapterError: null,
	};
}

function ownPlaceOf(
	serverBook: SyncResponseBook,
): Pick<Book, "sourceConnectorId" | "sourcePath" | "placeUpdatedAt"> {
	if (serverBook.isCopy) return { sourceConnectorId: null, sourcePath: null, placeUpdatedAt: 0 };
	const placeUpdatedAt = serverBook.placeUpdatedAt ?? 0;
	if (!serverBook.sourceConnectorId || !serverBook.sourcePath) {
		return { sourceConnectorId: null, sourcePath: null, placeUpdatedAt };
	}
	return {
		sourceConnectorId: serverBook.sourceConnectorId,
		sourcePath: serverBook.sourcePath,
		placeUpdatedAt,
	};
}

type CopyPlace = Pick<
	Book,
	"copyConnectorId" | "copyPath" | "copyOwnerId" | "copyConnectorLabel" | "copyPlaceWithheld"
>;

/** A copy's place as this pull states it; the pull is its only source, so no place clears it. */
export function copyPlaceOf(serverBook: SyncResponseBook): CopyPlace {
	const placed =
		serverBook.isCopy &&
		!!serverBook.sourceConnectorId &&
		!!serverBook.sourcePath &&
		!!serverBook.sourceOwnerId;
	return {
		copyConnectorId: placed ? (serverBook.sourceConnectorId ?? null) : null,
		copyPath: placed ? (serverBook.sourcePath ?? null) : null,
		copyOwnerId: placed ? (serverBook.sourceOwnerId ?? null) : null,
		copyConnectorLabel: placed ? (serverBook.sourceConnectorLabel ?? null) : null,
		copyPlaceWithheld: !placed && !!serverBook.isCopy && serverBook.sourcePlaceWithheld === true,
	};
}

function copyPlaceChanged(local: Book, next: CopyPlace): boolean {
	return (Object.keys(next) as (keyof CopyPlace)[]).some((key) => local[key] !== next[key]);
}

/**
 * Where a snapshot comes from. A backup never removes anything: its tombstones
 * and the server-only deletion paths are skipped, the sync toggles do not gate
 * it, and books missing here are added through `addBook` with their content.
 */
export type ApplySnapshotOptions =
	| { source: "sync"; isFirstPull: boolean }
	| {
			source: "backup";
			/** Inserts a book the library lacks, with its content; null when the backup holds none. */
			addBook: (row: Book) => Promise<Book | null>;
			/** Adds what a book the library already holds at the same text still lacks. */
			completeBook?: (local: Book) => Promise<void>;
			onBook?: (done: number, total: number) => void;
	  };

export type SnapshotCounts = {
	booksAdded: number;
	chaptersAdded: number;
	/** Books whose content the backup lacks or holds damaged. */
	booksSkipped: number;
	booksUpdated: number;
	positionsUpdated: number;
	highlightsAdded: number;
	highlightsUpdated: number;
	glossaryAdded: number;
	glossaryUpdated: number;
	sessionsAdded: number;
	sessionsUpdated: number;
	/** Bookmarks, goals, collections, shelves, wishlist items and speed tests added or updated. */
	otherRestored: number;
	settingsRestored: boolean;
	/** Rows the snapshot also holds where this device's revision is newer, so it was kept. */
	keptNewer: number;
	/** Books the snapshot holds that were deleted on this device; a delete is never undone. */
	deletedHere: number;
	/** Books this device holds at another text revision, so nothing of them merged. */
	heldBack: number;
};

export type SnapshotResult = {
	changed: boolean;
	/** Sync only: content the server is inferred to hold when it does not say (older servers). */
	inferredContentIds: Set<string>;
	liveBookIds: Set<string>;
	counts: SnapshotCounts;
	/** The books `counts.heldBack` counts. */
	heldBackIds: ReadonlySet<string>;
	mergedLists: MergedLists;
};

/**
 * The per-entity merge of a full snapshot into the local library, newer
 * revision wins. `pullSync` feeds it the server's response, a restore the
 * backup's data. The caller holds the sync lock.
 */
export async function applySnapshot(
	snapshot: SyncResponse,
	localBooks: Book[],
	options: ApplySnapshotOptions,
): Promise<SnapshotResult> {
	const backup = options.source === "backup" ? options : null;
	const localBookMap = new Map(localBooks.map((b) => [b.id, b]));
	const intake = await takeInRevisions(snapshot, localBookMap, !backup);
	for (const book of intake.takenIn) localBookMap.set(book.id, book);
	const data = withoutBooks(snapshot, intake.heldBack, intake.heldViews);
	const authoritativeContentIds = data.contentBookIds;
	const serverHasContent = new Set<string>();
	const counts: SnapshotCounts = {
		booksAdded: 0,
		chaptersAdded: 0,
		booksSkipped: 0,
		booksUpdated: 0,
		positionsUpdated: 0,
		highlightsAdded: 0,
		highlightsUpdated: 0,
		glossaryAdded: 0,
		glossaryUpdated: 0,
		sessionsAdded: 0,
		sessionsUpdated: 0,
		otherRestored: 0,
		settingsRestored: false,
		keptNewer: 0,
		deletedHere: 0,
		heldBack: intake.heldBack.size,
	};
	let changed = intake.takenIn.length > 0;

	// --- Merge series (before books, so chapter rows can FK-reference them) ---
	const localSeries = await queries.getSeriesForSync();
	const localSeriesMap = new Map(localSeries.map((s) => [s.id, s]));

	// seriesId → bookIds index, built once so the tombstone-cascade branch
	// below can drop entries from `localBookMap` in O(chapters) rather than
	// rescanning every local book per tombstoned series. (TASK-102)
	const localBooksBySeries = new Map<string, string[]>();
	for (const b of localBooks) {
		if (!b.seriesId) continue;
		const arr = localBooksBySeries.get(b.seriesId);
		if (arr) arr.push(b.id);
		else localBooksBySeries.set(b.seriesId, [b.id]);
	}

	for (const serverSeries of data.series ?? []) {
		const local = localSeriesMap.get(serverSeries.seriesId);

		if (serverSeries.deleted) {
			if (backup) continue;
			// Cascade: drop any local chapter rows for this series (and their
			// content/highlights/glossary). The server cascade-tombstones them on
			// push, but we don't need to keep local tombstones around either.
			// (TASK-102)
			const removedChapters = await queries.hardDeleteChaptersBySeriesId(serverSeries.seriesId);
			if (removedChapters > 0) {
				for (const id of localBooksBySeries.get(serverSeries.seriesId) ?? []) {
					localBookMap.delete(id);
				}
				localBooksBySeries.delete(serverSeries.seriesId);
				changed = true;
			}
			if (local) {
				await queries.hardDeleteSeries(serverSeries.seriesId);
				localSeriesMap.delete(serverSeries.seriesId);
				changed = true;
			}
			continue;
		}

		if (!local) {
			const coverImage = await normalizeIncomingCover(serverSeries.coverImage);
			await queries.addSeries({
				id: serverSeries.seriesId,
				title: serverSeries.title,
				author: serverSeries.author,
				coverImage,
				description: serverSeries.description,
				sourceUrl: serverSeries.sourceUrl,
				tocUrl: serverSeries.tocUrl,
				provider: serverSeries.provider,
				lastCheckedAt: serverSeries.lastCheckedAt,
				createdAt: serverSeries.createdAt,
				deleted: false,
				updatedAt: serverSeries.updatedAt,
			});
			localSeriesMap.set(serverSeries.seriesId, {
				id: serverSeries.seriesId,
				title: serverSeries.title,
				author: serverSeries.author,
				coverImage,
				description: serverSeries.description,
				sourceUrl: serverSeries.sourceUrl,
				tocUrl: serverSeries.tocUrl,
				provider: serverSeries.provider,
				lastCheckedAt: serverSeries.lastCheckedAt,
				createdAt: serverSeries.createdAt,
				deleted: false,
				updatedAt: serverSeries.updatedAt,
			});
			changed = true;
			continue;
		}

		// Local tombstone awaiting push: don't resurrect.
		if (local.deleted) continue;

		if (serverSeries.updatedAt > local.updatedAt) {
			await queries.updateSeries(serverSeries.seriesId, {
				title: serverSeries.title,
				author: serverSeries.author,
				coverImage: await normalizeIncomingCover(serverSeries.coverImage),
				description: serverSeries.description,
				tocUrl: serverSeries.tocUrl,
				lastCheckedAt: serverSeries.lastCheckedAt,
				updatedAt: serverSeries.updatedAt,
			});
			changed = true;
		}
	}

	// --- Merge books ---
	// Chapter rows from the server never carry content (bookToSync/server both suppress it),
	// so inserting them via addBookWithContent one-by-one wastes 2N sequential DB round-trips.
	// Buffer them here and bulk-insert below after the loop — same chunk strategy as
	// addSeriesWithChapters. Standalone books with real content still use addBookWithContent.
	const newChapterRows: Book[] = [];
	// Deleted after the loop, once the book they were merged into is in place.
	const mergedAway: { id: string; into: string }[] = [];
	const deletedSources: SourcePair[] = [];

	for (const [i, serverBook] of data.books.entries()) {
		backup?.onBook?.(i, data.books.length);
		const local = localBookMap.get(serverBook.bookId);

		// Server tombstone: hard-delete locally if present, then move on (no content needed).
		if (serverBook.deleted) {
			if (!backup && serverBook.sourceConnectorId && serverBook.sourcePath) {
				deletedSources.push({
					connectorId: serverBook.sourceConnectorId,
					sourcePath: serverBook.sourcePath,
				});
			}
			if (local && !backup && serverBook.mergedInto && !local.deleted) {
				mergedAway.push({ id: serverBook.bookId, into: serverBook.mergedInto });
				localBookMap.delete(serverBook.bookId);
			} else if (local && !backup) {
				await queries.hardDeleteBook(serverBook.bookId);
				localBookMap.delete(serverBook.bookId);
				changed = true;
			}
			continue;
		}

		// Fallback inference for servers that don't report `contentBookIds`. Only
		// applies to standalone books: chapter rows are intentionally contentless in
		// sync payloads, and marking them content-present would suppress future
		// standalone uploads if schemas ever drift. Note this can only ever add ids:
		// it treats "the server has a row and so do I" as proof the content is there,
		// which is why the authoritative list is preferred.
		if (
			!backup &&
			!authoritativeContentIds &&
			!serverBook.seriesId &&
			(serverBook.content || localBookMap.has(serverBook.bookId))
		) {
			serverHasContent.add(serverBook.bookId);
		}

		if (!local) {
			// New book from server. Add if we have content, OR if it's a serial chapter
			// (pending chapters have empty content but still need a row to drive the UI).
			// Don't resurrect chapter rows for series the user has deleted locally
			// (or that don't exist locally because we cascaded). Without this, an
			// older server that hasn't cascade-tombstoned its chapter rows yet would
			// keep refilling the local DB. (TASK-102)
			if (serverBook.seriesId) {
				const parentSeries = localSeriesMap.get(serverBook.seriesId);
				if (!parentSeries || parentSeries.deleted) continue;
			}
			const isChapter = !!serverBook.seriesId;
			// Before the row: a row stamped with a picture it lacks would be a reset.
			if (typeof serverBook.customCover === "string") {
				await queries.writeCustomCoverImage(serverBook.bookId, serverBook.customCover);
			}
			if (backup) {
				// The server assigns origin keys per account on the next push.
				const row = {
					...buildBookRowFromServer(serverBook, serverBook.chapterStatus),
					originKey: null,
				};
				const added = await backup.addBook(row);
				if (added) {
					localBookMap.set(added.id, added);
					if (isChapter) counts.chaptersAdded++;
					else counts.booksAdded++;
					changed = true;
				} else if (isChapter) {
					newChapterRows.push({ ...row, chapterStatus: "pending" });
					counts.chaptersAdded++;
				} else {
					counts.booksSkipped++;
				}
				continue;
			}
			// A page book has no text: its row and cover are the whole book.
			if (serverBook.content || isChapter || serverBook.positionUnit === "page") {
				const chapterStatus =
					isChapter && !serverBook.content ? "pending" : (serverBook.chapterStatus ?? "fetched");
				const row = buildBookRowFromServer(serverBook, chapterStatus);

				if (isChapter && !serverBook.content) {
					// Buffer for batch insert; no content to store. Map updated after flush
					// so it only references rows that actually committed.
					newChapterRows.push(row);
				} else {
					// Standalone book with content (or rare: chapter that carries content).
					await queries.addServerBookWithContent(
						row,
						serverBook.content ?? "",
						await normalizeIncomingCover(serverBook.coverImage),
						serverBook.chapters ?? null,
						serverBook.linkRanges ?? null,
						serverBook.markup ?? null,
					);
					localBookMap.set(serverBook.bookId, row);
				}
				changed = true;
			}
			continue;
		}

		// Local tombstone awaiting push: don't let server data resurrect or bump it.
		// Remove from the local map so highlights for this book aren't merged either.
		if (local.deleted) {
			localBookMap.delete(serverBook.bookId);
			if (backup && !serverBook.seriesId) counts.deletedHere++;
			continue;
		}

		if (backup?.completeBook && !serverBook.seriesId) await backup.completeBook(local);

		// The server already holds this finish, so it claims no revision of its own.
		const finish = finishToAdopt(local, serverBook);
		if (finish) {
			await queries.updateBook(serverBook.bookId, finish, Date.now(), { isDeviceLocal: true });
			changed = true;
		}

		// A fact like the finish above, merged earliest-wins on its own.
		if (
			serverBook.firstSittingAt != null &&
			(local.firstSittingAt == null || serverBook.firstSittingAt < local.firstSittingAt)
		) {
			await queries.markFirstSitting(serverBook.bookId, serverBook.firstSittingAt);
			changed = true;
		}

		if (!backup && (serverBook.isCopy ?? false) !== local.isCopy) {
			await queries.updateBook(
				serverBook.bookId,
				{ isCopy: serverBook.isCopy ?? false },
				Date.now(),
				{ isDeviceLocal: true },
			);
			changed = true;
		}

		const copyPlace = copyPlaceOf(serverBook);
		if (!backup && copyPlaceChanged(local, copyPlace)) {
			await queries.updateBook(serverBook.bookId, copyPlace, Date.now(), { isDeviceLocal: true });
			changed = true;
		}

		// The origin key is the server's to assign and carries no revision: any
		// difference (first pull after the column landed, a rotated secret) is
		// adopted as is. A backup's may belong to another account.
		if (!backup && serverBook.originKey && serverBook.originKey !== local.originKey) {
			await queries.updateBook(serverBook.bookId, { originKey: serverBook.originKey }, Date.now(), {
				isDeviceLocal: true,
			});
			changed = true;
		}

		if (serverBook.updatedAt > local.updatedAt && positionPastText(local, serverBook)) {
			log.error(
				"sync",
				`pull: position ${serverBook.wordPosition} of ${serverBook.bookId} lies past its text, kept ours`,
			);
			reportEvent("pull_position_past_text");
		}
		// Position and reader-editable metadata move as one revision of the row.
		const update = buildBookMergeUpdate(local, serverBook);
		if (update) {
			// Stamped with the server's timestamp, not now: this replays a change
			// made on another device, and a finish that happened in March must
			// not be recorded as happening today.
			const { unrouted, skippedPosition } = await queries.applyBookMerge(
				serverBook.bookId,
				update,
				serverBook.updatedAt,
			);
			if (unrouted.length > 0) reportEvent("book_merge_unrouted", { extra: { keys: unrouted } });
			if (skippedPosition) reportMissedPosition(serverBook.bookId, skippedPosition);
			if (update.customCoverUpdatedAt !== undefined) {
				queryClient.invalidateQueries({ queryKey: bookKeys.covers });
			}
			changed = true;
			if (!serverBook.seriesId) counts.booksUpdated++;
			if (update.wordPosition !== undefined && !skippedPosition) counts.positionsUpdated++;
		} else if (serverBook.updatedAt < local.updatedAt) {
			counts.keptNewer++;
		}

		// Device-local, so the position revision stays where it is.
		const seeded = lastReadBackfill(local, serverBook, update);
		if (seeded != null) {
			await queries.updateBook(serverBook.bookId, { lastRead: seeded }, Date.now(), {
				isDeviceLocal: true,
			});
			changed = true;
		}
	}

	// Flush buffered chapter rows as chunked bulk inserts. insertChapters uses
	// onConflictDoNothing so this is safe even if rows arrive from the server twice.
	// Only update localBookMap after the flush succeeds. The highlights merge below
	// uses localBookMap.has() to guard against orphans, so rows that fail to commit
	// must not appear there.
	if (newChapterRows.length > 0) {
		log("sync", `pull: batch-inserting ${newChapterRows.length} new chapter rows`);
		await queries.insertChapters(newChapterRows);
		for (const row of newChapterRows) localBookMap.set(row.id, row);
	}
	if (mergedAway.length > 0) {
		await deleteMergedAway(mergedAway);
		changed = true;
	}
	await rememberSkippedSources(deletedSources).catch((err) =>
		log.warn("sync", "pull: could not remember deleted sources", redactLocator(errorMessage(err))),
	);

	// --- Merge settings ---
	const localSettings = await queries.getSettings();
	// A fresh install's settings row is stamped at creation, so it always looks
	// newer than a backup's: into an empty library the backup's settings win.
	const adoptWholesale = backup
		? !localBooks.some((b) => !b.deleted)
		: options.source === "sync" && options.isFirstPull;
	if (data.settings && shouldAdoptServerSettings(data.settings, localSettings, adoptWholesale)) {
		// Restamped: the account already holds a newer row (the install's first push),
		// and its last-write-wins would otherwise revert the restored settings.
		await adoptServerSettings(
			backup && adoptWholesale ? { ...data.settings, updatedAt: Date.now() } : data.settings,
		);
		changed = true;
		if (backup) counts.settingsRestored = true;
	} else if (!backup && data.settings && (await adoptFirstMix(data.settings, localSettings))) {
		changed = true;
	}
	if (options.source === "sync" && options.isFirstPull) await markServerSettingsAdopted();

	// --- Merge highlights ---
	if (backup || localSettings.syncHighlights) {
		const localHighlights = await queries.getAllHighlights();
		const localHighlightMap = new Map(localHighlights.map((h) => [h.id, h]));
		const snappedByBook = new Map<string, string[]>();

		for (const serverHL of data.highlights) {
			if (serverHL.deleted) {
				// Server says deleted - remove locally if exists
				if (!backup && localHighlightMap.has(serverHL.highlightId)) {
					await queries.deleteHighlight(serverHL.highlightId);
					changed = true;
				}
				continue;
			}

			// Skip highlights for books not in local DB (avoids orphans)
			if (!localBookMap.has(serverHL.bookId)) continue;

			const local = localHighlightMap.get(serverHL.highlightId);
			if (!local) {
				// New highlight from server - add locally. Pull canonical
				// word anchors when present (ADR-0002 mirrored upload).
				await queries.addHighlight({
					id: serverHL.highlightId,
					bookId: serverHL.bookId,
					startWord: wordPos(serverHL.startWord),
					startCharInWord: serverHL.startCharInWord,
					endWord: wordPos(serverHL.endWord),
					endCharInWord: serverHL.endCharInWord,
					color: serverHL.color,
					note: serverHL.note,
					text: serverHL.text ?? null,
					createdAt: serverHL.createdAt,
					updatedAt: serverHL.updatedAt,
				});
				changed = true;
				counts.highlightsAdded++;
				if (serverHL.anchorSnapped) {
					snappedByBook.set(serverHL.bookId, [
						...(snappedByBook.get(serverHL.bookId) ?? []),
						serverHL.highlightId,
					]);
				}
			} else if (serverHL.updatedAt > local.updatedAt) {
				// Server is newer - update locally
				await queries.updateHighlight(serverHL.highlightId, {
					color: serverHL.color,
					note: serverHL.note,
					updatedAt: serverHL.updatedAt,
				});
				changed = true;
				counts.highlightsUpdated++;
			} else if (serverHL.updatedAt < local.updatedAt) {
				counts.keptNewer++;
			}
		}
		for (const [bookId, ids] of snappedByBook) {
			// Best effort: a highlight not re-found stays where the server put it.
			await queries.refindPulledHighlights(bookId, ids).catch((err: unknown) => {
				log("sync", `pull: re-finding ${ids.length} highlight(s) failed: ${errorMessage(err)}`);
			});
		}
	}

	// --- Merge glossary entries ---
	if (backup || localSettings.syncGlossary) {
		const localEntries = await queries.getAllEntries();
		const localEntryMap = new Map(localEntries.map((e) => [e.id, e]));

		for (const serverEntry of data.glossaryEntries ?? []) {
			if (serverEntry.deleted) {
				if (!backup && localEntryMap.has(serverEntry.entryId)) {
					await queries.deleteEntry(serverEntry.entryId);
					changed = true;
				}
				continue;
			}

			// Book-scoped entries for unknown books are skipped (orphan guard);
			// global entries (bookId === null) always merge.
			if (serverEntry.bookId !== null && !localBookMap.has(serverEntry.bookId)) continue;

			const local = localEntryMap.get(serverEntry.entryId);
			if (!local) {
				await queries.addEntry({
					id: serverEntry.entryId,
					bookId: serverEntry.bookId,
					label: serverEntry.label,
					notes: serverEntry.notes,
					color: serverEntry.color,
					hideMarker: serverEntry.hideMarker,
					image: serverEntry.image ?? null,
					createdAt: serverEntry.createdAt,
					updatedAt: serverEntry.updatedAt,
				});
				changed = true;
				counts.glossaryAdded++;
			} else if (serverEntry.updatedAt > local.updatedAt) {
				await queries.updateEntry(serverEntry.entryId, {
					label: serverEntry.label,
					notes: serverEntry.notes,
					color: serverEntry.color,
					bookId: serverEntry.bookId,
					hideMarker: serverEntry.hideMarker,
					// Absent: a server or device that predates pictures said nothing about it.
					...(serverEntry.image !== undefined ? { image: serverEntry.image } : {}),
					updatedAt: serverEntry.updatedAt,
				});
				changed = true;
				counts.glossaryUpdated++;
			}
		}
	}

	// --- Merge reading sessions ---
	if (backup || localSettings.syncStats) {
		const incoming: ReadingSession[] = [];
		let rejected = 0;
		for (const serverSession of data.readingSessions ?? []) {
			const parsed = SyncReadingSessionSchema.safeParse(serverSession);
			if (!parsed.success) {
				rejected++;
				continue;
			}
			const row = parsed.data;
			incoming.push({
				id: row.sessionId,
				bookId: row.bookId,
				mode: row.mode,
				startedAt: row.startedAt,
				endedAt: row.endedAt,
				durationMs: row.durationMs,
				wordsRead: row.wordsRead,
				startWord: wordPos(row.startWord),
				endWord: wordPos(row.endWord),
				furthestWord: row.furthestWord == null ? null : wordPos(row.furthestWord),
				wpmAvg: row.wpmAvg,
				fontSize: row.fontSize ?? null,
				segmentWpm: row.segmentWpm ?? null,
				updatedAt: row.updatedAt,
			});
		}
		if (rejected > 0) log("sync", `pull: skipped ${rejected} malformed session(s)`);
		if (incoming.length > 0) {
			if (backup) {
				const known = new Map(
					(await queries.getAllReadingSessions()).map((r) => [r.id, r.updatedAt]),
				);
				for (const row of incoming) {
					const localUpdatedAt = known.get(row.id);
					if (localUpdatedAt === undefined) counts.sessionsAdded++;
					else if (localUpdatedAt < row.updatedAt) counts.sessionsUpdated++;
				}
			}
			await queries.upsertReadingSessions(incoming);
			changed = true;
		}
		if (!backup && data.deletedSessionIdsAsOf !== undefined) {
			const deletedIds = DeletedSessionIdsSchema.parse(data.deletedSessionIds);
			// Before the delete: an open sitting must move to a new id first, or its
			// next checkpoint re-creates the row the server will never accept again.
			notifySessionsDeleted(deletedIds);
			await queries.deleteReadingSessions(deletedIds);
			if (deletedIds.length > 0) changed = true;
			await setSessionTombstoneWatermark(data.deletedSessionIdsAsOf);
		}
		// Absent from an older server: leave local speed tests alone.
		if (data.speedTests) {
			const merge = buildSpeedTestMerge(await queries.getSpeedTests(), data.speedTests);
			if (merge.rejected > 0) {
				log("sync", `pull: skipped ${merge.rejected} malformed speed test(s)`);
			}
			if (merge.upserts.length > 0) await queries.upsertSpeedTests(merge.upserts);
			counts.otherRestored += merge.upserts.length;
			if (merge.deletes.length > 0 && !backup) await queries.hardDeleteSpeedTests(merge.deletes);
			if (merge.upserts.length > 0 || (merge.deletes.length > 0 && !backup)) changed = true;
		}
	}

	const liveBookIds = new Set(
		[...localBookMap.values()].filter((b) => !b.deleted).map((b) => b.id),
	);
	// Goals are plans, not stats: they sync with stats sync off too.
	// Absent from an older server: leave local goals alone.
	if (data.readingGoals) {
		const merge = buildGoalMerge(
			await queries.getAllGoalsForSync(),
			data.readingGoals,
			liveBookIds,
		);
		if (merge.rejected > 0) log("sync", `pull: skipped ${merge.rejected} malformed goal(s)`);
		if (merge.upserts.length > 0) await queries.upsertGoals(merge.upserts);
		counts.otherRestored += merge.upserts.length;
		if (merge.deletes.length > 0 && !backup) await queries.hardDeleteGoals(merge.deletes);
		if (merge.upserts.length > 0 || (merge.deletes.length > 0 && !backup)) {
			await queries.resolveActiveGoalConflicts();
			changed = true;
		}
	}
	// Absent from an older server: leave local bookmarks alone.
	if (data.bookmarks) {
		const merge = buildBookmarkMerge(
			await queries.getAllBookmarksForSync(),
			data.bookmarks,
			liveBookIds,
		);
		if (merge.rejected > 0) {
			log("sync", `pull: skipped ${merge.rejected} malformed bookmark(s)`);
		}
		if (merge.upserts.length > 0) await queries.upsertBookmarks(merge.upserts);
		counts.otherRestored += merge.upserts.length;
		if (merge.deletes.length > 0 && !backup) await queries.hardDeleteBookmarks(merge.deletes);
		if (merge.upserts.length > 0 || (merge.deletes.length > 0 && !backup)) changed = true;
	}
	// Absent from an older server: leave the local wishlist alone.
	if (data.wishlist) {
		const merge = buildWishlistMerge(await queries.getAllWishlistForSync(), data.wishlist);
		if (merge.rejected > 0) {
			log("sync", `pull: skipped ${merge.rejected} malformed wishlist item(s)`);
		}
		if (merge.upserts.length > 0) await queries.upsertWishlist(merge.upserts);
		counts.otherRestored += merge.upserts.length;
		if (merge.deletes.length > 0 && !backup) await queries.hardDeleteWishlist(merge.deletes);
		if (merge.upserts.length > 0 || (merge.deletes.length > 0 && !backup)) changed = true;
	}
	// Absent from an older server: leave local custom themes alone.
	if (data.customThemes) {
		const merge = buildCustomThemeMerge(
			await queries.getAllCustomThemesForSync(),
			data.customThemes,
		);
		if (merge.rejected > 0) {
			log("sync", `pull: skipped ${merge.rejected} malformed custom theme(s)`);
		}
		if (merge.upserts.length > 0) {
			await queries.upsertCustomThemes(merge.upserts);
			counts.otherRestored += merge.upserts.length;
			changed = true;
		}
	}
	// Absent from an older server: leave local saved mixes alone.
	if (data.savedMixes) {
		const merge = buildSavedMixMerge(await queries.getAllSavedMixesForSync(), data.savedMixes);
		if (merge.rejected > 0) log("sync", `pull: skipped ${merge.rejected} malformed saved mix(es)`);
		if (merge.upserts.length > 0) {
			await queries.upsertSavedMixes(merge.upserts);
			counts.otherRestored += merge.upserts.length;
			changed = true;
		}
	}
	// Absent from an older server and an older backup: leave local connections alone.
	if (data.connectors) {
		const merge = buildConnectorMerge(await queries.getAllConnectorsForSync(), data.connectors);
		if (merge.rejected > 0) {
			log("sync", `pull: skipped ${merge.rejected} malformed connector row(s)`);
		}
		if (merge.upserts.length > 0) await queries.upsertConnectors(merge.upserts);
		if (merge.deletes.length > 0 && !backup) {
			// Removed on another device: the keys this device holds for it go too.
			// A key file that cannot be deleted must not fail every later pull; the row goes anyway.
			const removed = await Promise.allSettled(
				merge.deletes.map((id) => deleteConnectorConfig(id)),
			);
			if (removed.some((r) => r.status === "rejected"))
				log.warn("sync", "connector keys not deleted");
			await queries.hardDeleteConnectors(merge.deletes);
		}
		if (merge.upserts.length > 0 || (merge.deletes.length > 0 && !backup)) changed = true;
	}
	// Absent from an older server: leave local collections alone.
	if (data.collections || data.collectionBooks) {
		const [localCollections, localCollectionBooks] = await Promise.all([
			queries.getAllCollectionsForSync(),
			queries.getAllCollectionBooksForSync(),
		]);
		const merge = buildCollectionMerge(
			{ collections: localCollections, collectionBooks: localCollectionBooks },
			{ collections: data.collections ?? [], collectionBooks: data.collectionBooks ?? [] },
		);
		if (merge.rejected > 0) {
			log("sync", `pull: skipped ${merge.rejected} malformed collection row(s)`);
		}
		if (merge.collections.length > 0) await queries.upsertCollections(merge.collections);
		counts.otherRestored += merge.collections.length;
		if (merge.collectionBooks.length > 0) {
			await queries.upsertCollectionBooks(merge.collectionBooks);
		}
		if (merge.collections.length > 0 || merge.collectionBooks.length > 0) changed = true;
	}
	if (data.collectionEntries) {
		const merge = buildCollectionEntryMerge(
			await queries.getAllCollectionEntriesForSync(),
			data.collectionEntries,
		);
		if (merge.rejected > 0) {
			log("sync", `pull: skipped ${merge.rejected} malformed collection entry row(s)`);
		}
		if (merge.entries.length > 0) {
			await queries.upsertCollectionEntries(merge.entries);
			counts.otherRestored += merge.entries.length;
			changed = true;
		}
	}
	// Absent from an older server: leave local shelves alone.
	if (data.smartShelves) {
		const merge = buildSmartShelfMerge(
			await queries.getAllSmartShelvesForSync(),
			data.smartShelves,
		);
		if (merge.rejected > 0) {
			log("sync", `pull: skipped ${merge.rejected} malformed smart shelf row(s)`);
		}
		counts.otherRestored += merge.shelves.length;
		if (merge.shelves.length > 0) {
			await queries.upsertSmartShelves(merge.shelves);
			changed = true;
		}
	}
	// Positions may have moved past the finish on another device or a reader.
	await queries.completeFinishedGoals();
	return {
		changed,
		inferredContentIds: serverHasContent,
		liveBookIds,
		counts,
		heldBackIds: intake.heldBack,
		mergedLists: {
			highlights: !!backup || localSettings.syncHighlights,
			glossary: !!backup || localSettings.syncGlossary,
		},
	};
}

/** Refreshes every view a merge can touch. */
export function invalidateMergedData(): void {
	queryClient.invalidateQueries({ queryKey: bookKeys.all });
	queryClient.invalidateQueries({ queryKey: settingsKeys.all });
	queryClient.invalidateQueries({ queryKey: customThemeKeys.all });
	queryClient.invalidateQueries({ queryKey: savedMixKeys.all });
	queryClient.invalidateQueries({ queryKey: glossaryKeys.all });
	queryClient.invalidateQueries({ queryKey: serialKeys.all });
	queryClient.invalidateQueries({ queryKey: readingSessionKeys.all });
	queryClient.invalidateQueries({ queryKey: statsKeys.all });
	// Not left to the invalidation alone: a query nobody is watching emits nothing more.
	requestReminderSync();
	// Pulled hints or collections can complete a series this device had only one book of.
	void scheduleCollectionReconcile();
}
