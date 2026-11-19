import { Preferences } from "@capacitor/preferences";
import {
	type ContentQuotaExceeded,
	DELETE_ACCOUNT_REFUSAL_MESSAGES,
	DELETE_SESSIONS_BATCH_MAX,
	type DeleteAccountRefusal,
	type DeleteAccountRequest,
	DeletedSessionIdsSchema,
	formatSyncCapabilities,
	isDeleteAccountRefusal,
	isSyncEligible,
	MAX_SYNCED_CONTENT_BYTES,
	MAX_SYNCED_COVER_CHARS,
	MAX_SYNCED_JSON_CHARS,
	pick,
	SYNC_CAPABILITIES_HEADER,
	SYNCED_SETTING_KEYS,
	type SyncBook,
	type SyncGlossaryEntry,
	type SyncHighlight,
	type SyncPayload,
	type SyncPushStamps,
	SyncPushStampsSchema,
	type SyncReadingGoal,
	SyncReadingGoalSchema,
	type SyncReadingSession,
	SyncReadingSessionSchema,
	type SyncResponse,
	type SyncResponseBook,
	type SyncSeries,
	type SyncSettings,
	wordPos,
} from "@lesefluss/core";
import { exposeRemoteSettingsApply } from "../../test-hooks/sync";
import { log } from "../../utils/log";
import { AuthedFetchError, type AuthedFetchOptions, authedFetch } from "../authed-fetch";
import { normalizeIncomingCover } from "../covers/shrink-legacy-covers";
import {
	bookKeys,
	glossaryKeys,
	readingSessionKeys,
	serialKeys,
	settingsKeys,
	statsKeys,
	syncKeys,
} from "../db/hooks/query-keys";
import { queries } from "../db/queries";
import type {
	Book,
	BookContent,
	GlossaryEntry,
	Highlight,
	ReadingGoal,
	ReadingSession,
	Series,
	Settings,
} from "../db/schema";
import { requestReminderSync } from "../goal-reminders";
import { reportLoweredRevision, reportMissedPosition } from "../position-revisions";
import { clearDeliveredPushes, unregisterPush } from "../push";
import { queryClient } from "../query-client";
import { sittingCarries } from "../reading-sessions/carry";
import { notifySessionsDeleted } from "../reading-sessions/deleted";
import { scheduleSeriesReconcile } from "../series-collections";
import { reportEvent } from "../telemetry";
import { SYNC_URL } from "./auth-client";
import { buildBookMergeUpdate } from "./book-merge";
import { buildBookmarkMerge, pushableBookmarks } from "./bookmark-sync";
import { type NotBackedUpBook, reportBooksNotBackedUp } from "./cloud-storage";
import { buildCollectionMerge, pushableCollections } from "./collection-sync";
import {
	forgetReported,
	getQuotaBlock,
	isContentQuotaExceeded,
	reconcileQuotaBlock,
	recordQuotaRejection,
} from "./content-quota";
import { recordServerTime } from "./server-clock";
import {
	addServerContentIds,
	getServerContentIds,
	setServerContentIds,
} from "./server-content-cache";
import {
	clearToken,
	getSessionPushWatermark,
	getSessionTombstoneWatermark,
	getToken,
	hasAdoptedServerSettings,
	isSyncReady,
	LAST_SYNCED_KEY,
	markServerSettingsAdopted,
	SESSIONS_PUSHED_KEY,
	SYNC_ENABLED,
	setSessionTombstoneWatermark,
} from "./session";
import { buildSmartShelfMerge, pushableSmartShelves } from "./smart-shelf-sync";
import { buildSpeedTestMerge, pushableSpeedTests } from "./speed-test-sync";
import { buildWishlistMerge, pushableWishlist } from "./wishlist-sync";
import { setWithheldBookCount } from "./withheld-books";

export { openBrowserSignIn } from "./browser-sign-in";
export {
	type CloudStorage,
	getCloudStorage,
	type NotBackedUpBook,
	notBackedUpMessage,
	onBooksNotBackedUp,
	syncedWithBlockedMessage,
} from "./cloud-storage";
export {
	type DeviceCodeGrant,
	type DevicePollResult,
	DeviceSignInError,
	pollDeviceToken,
	requestDeviceCode,
} from "./device-sign-in";
export { PasswordResetError, requestPasswordReset } from "./password-reset";
export { PasswordSignInError, signInWithPassword } from "./password-sign-in";
export { loadServerClockOffset } from "./server-clock";
export {
	adoptSyncIdentity,
	beginAuthLoginHandoff,
	consumeAuthLoginHandoffState,
	finalizeVerifiedAuthLoginHandoff,
	getLastSynced,
	getToken,
	getUserEmail,
	IS_WEB_BUILD,
	NATIVE_SYNC_ENABLED,
	onSessionLost,
	resetSessionPushWatermark,
	SYNC_ENABLED,
} from "./session";
export { SIGN_IN_FAILED_MESSAGE } from "./sign-in-copy";
export { webSignInHref } from "./web-sign-in";
export { dismissWithheldNotice, getWithheldBooks } from "./withheld-books";

const PENDING_SIGN_OUT_KEY = "sync_pending_sign_out";

export async function signOut(): Promise<void> {
	const token = await getToken();
	unregisterPush().catch((err) => log.warn("push", "unregister failed:", err));
	clearDeliveredPushes().catch((err) => log.warn("push", "clearing notifications failed:", err));
	// Behind the sync lock: a push in flight persists what the server now holds once
	// it resolves, which would write this account's caches straight back after the
	// clear and hand them to whoever signs in next.
	await withSyncLock(clearToken);
	if (token && SYNC_URL) {
		await Preferences.set({
			key: PENDING_SIGN_OUT_KEY,
			value: JSON.stringify([...(await pendingSignOuts()), token]),
		});
		retryPendingSignOut().catch((err) => log.warn("sync", "pending sign-out retry failed:", err));
	}
}

async function pendingSignOuts(): Promise<string[]> {
	const { value } = await Preferences.get({ key: PENDING_SIGN_OUT_KEY });
	try {
		const parsed: unknown = value ? JSON.parse(value) : [];
		return Array.isArray(parsed) ? parsed.filter((t): t is string => typeof t === "string") : [];
	} catch {
		return [];
	}
}

/** A 401 means the session is already gone; any other failure may leave it alive, so it is tried again. */
function isSessionEnded(res: Response): boolean {
	return res.ok || res.status === 401;
}

let pendingRetry: Promise<void> | null = null;

/**
 * Ends on the server the sessions this device signed out of while offline.
 * Until then each session stays valid, and so does the push token bound to it,
 * so a signed-out phone would keep showing that account's notifications.
 * Concurrent calls share one attempt.
 */
export function retryPendingSignOut(): Promise<void> {
	pendingRetry ??= signOutPendingSessions().finally(() => {
		pendingRetry = null;
	});
	return pendingRetry;
}

async function signOutPendingSessions(): Promise<void> {
	if (!SYNC_URL) return;
	const tokens = await pendingSignOuts();
	if (tokens.length === 0) return;
	const remaining: string[] = [];
	for (const token of tokens) {
		try {
			const res = await fetch(`${SYNC_URL}/api/auth/sign-out`, {
				method: "POST",
				// better-auth answers 415 without a JSON content type and keeps the session.
				headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
				body: "{}",
			});
			if (!isSessionEnded(res)) remaining.push(token);
		} catch {
			remaining.push(token);
		}
	}
	// Re-read: a sign-out during the requests may have added a token.
	const added = (await pendingSignOuts()).filter((t) => !tokens.includes(t));
	const next = [...remaining, ...added];
	if (next.length > 0) {
		await Preferences.set({ key: PENDING_SIGN_OUT_KEY, value: JSON.stringify(next) });
	} else {
		await Preferences.remove({ key: PENDING_SIGN_OUT_KEY });
	}
	// Back online, so the FCM token delete that failed at sign-out can land, unless
	// someone has signed in since and the token is theirs now.
	if (remaining.length < tokens.length && !(await getToken())) {
		await unregisterPush().catch((err) => log.warn("push", "unregister failed:", err));
	}
}

// ---------------------------------------------------------------------------
// Fetch helper
// ---------------------------------------------------------------------------

/**
 * POST the push. A quota 413 is not a failure: the server committed everything
 * but the listed books' content, so its body is returned for the caller to act on.
 */
async function postPush(body: string): Promise<{
	quotaRejection: ContentQuotaExceeded | null;
	stamps: SyncPushStamps | null;
}> {
	try {
		const res = await authedFetch("/api/sync", {
			method: "POST",
			body,
			headers: { [SYNC_CAPABILITIES_HEADER]: formatSyncCapabilities() },
		});
		// 204 when no stamp was clamped, and from servers that pre-date stamps.
		return {
			quotaRejection: null,
			stamps: res.status === 200 ? readPushStamps(await res.json()) : null,
		};
	} catch (err) {
		if (err instanceof AuthedFetchError && err.status === 413 && isContentQuotaExceeded(err.body)) {
			return { quotaRejection: err.body, stamps: readPushStamps(err.body.stamps) };
		}
		throw toSyncError(err);
	}
}

function readPushStamps(body: unknown): SyncPushStamps | null {
	if (body === undefined) return null;
	const parsed = SyncPushStampsSchema.safeParse(body);
	if (parsed.success) return parsed.data;
	log.error("sync", "push: unreadable stamps in the server's answer", parsed.error.issues);
	return null;
}

/**
 * Takes the stamps the server clamped a push to, so a clock running ahead stops
 * hiding newer rows from other devices behind its own future stamps. Each stamp
 * moves only while it is still the one pushed: a save made during the push keeps
 * its own, and the next push clamps that one.
 */
async function adoptPushStamps(payload: SyncPayload, stamps: SyncPushStamps): Promise<void> {
	const pushedBooks = new Map(payload.books.map((book) => [book.bookId, book]));
	for (const stored of stamps.books) {
		const pushed = pushedBooks.get(stored.bookId);
		if (!pushed) continue;
		await queries.adoptBookStamps(stored.bookId, pushed, stored);
		adoptCachedBookStamps(stored.bookId, pushed, stored);
		if (stored.updatedAt < pushed.updatedAt) {
			reportLoweredRevision(stored.bookId, pushed.updatedAt, stored.updatedAt);
		}
	}
	if (payload.settings && stamps.settingsUpdatedAt !== null) {
		await queries.adoptSettingsStamp(payload.settings.updatedAt, stamps.settingsUpdatedAt);
	}
}

/**
 * The cached rows get the same compare-and-set as the DB: patched, not
 * invalidated, because a reader opened from the library seeds from the cached
 * row on its first render, before any refetch lands.
 */
function adoptCachedBookStamps(
	bookId: string,
	pushed: Pick<SyncBook, "updatedAt" | "metadataUpdatedAt" | "seriesUpdatedAt">,
	stored: SyncPushStamps["books"][number],
): void {
	const lower = (book: Book): Book => {
		if (book.id !== bookId) return book;
		const updatedAt =
			book.updatedAt === pushed.updatedAt && stored.updatedAt < pushed.updatedAt
				? stored.updatedAt
				: book.updatedAt;
		const metadataUpdatedAt =
			pushed.metadataUpdatedAt != null &&
			book.metadataUpdatedAt === pushed.metadataUpdatedAt &&
			stored.metadataUpdatedAt < pushed.metadataUpdatedAt
				? stored.metadataUpdatedAt
				: book.metadataUpdatedAt;
		const seriesUpdatedAt =
			pushed.seriesUpdatedAt != null &&
			stored.seriesUpdatedAt !== undefined &&
			book.seriesUpdatedAt === pushed.seriesUpdatedAt &&
			stored.seriesUpdatedAt < pushed.seriesUpdatedAt
				? stored.seriesUpdatedAt
				: book.seriesUpdatedAt;
		if (
			updatedAt === book.updatedAt &&
			metadataUpdatedAt === book.metadataUpdatedAt &&
			seriesUpdatedAt === book.seriesUpdatedAt
		)
			return book;
		return { ...book, updatedAt, metadataUpdatedAt, seriesUpdatedAt };
	};
	queryClient.setQueryData<Book | undefined>(bookKeys.detail(bookId), (book) =>
		book ? lower(book) : book,
	);
	queryClient.setQueryData<{ books: Book[]; covers: Map<string, string> }>(bookKeys.all, (list) =>
		list ? { ...list, books: list.books.map(lower) } : list,
	);
	queryClient.setQueryData<Book[]>(bookKeys.allIncludingChapters, (books) => books?.map(lower));
}

async function syncFetch(path: string, options?: AuthedFetchOptions): Promise<Response> {
	try {
		return await authedFetch(path, options);
	} catch (err) {
		throw toSyncError(err);
	}
}

function toSyncError(err: unknown): unknown {
	return err instanceof AuthedFetchError
		? new Error(`Sync failed (${err.status}): ${err.text}`)
		: err;
}

/** The server refused the deletion (wrong or missing password, stale sign-in); nothing was deleted. */
export class AccountDeletionRefusedError extends Error {
	constructor(readonly reason: DeleteAccountRefusal) {
		super(DELETE_ACCOUNT_REFUSAL_MESSAGES[reason]);
		this.name = "AccountDeletionRefusedError";
	}
}

/**
 * Deletes the signed-in account and everything the server holds for it, then
 * drops the local session. Under the sync lock so no push runs with the dead
 * token and gets a 401 that reads as an expired session.
 * Throws AccountDeletionRefusedError when the server does not accept `password`.
 */
export async function deleteAccount(password: string): Promise<void> {
	await withSyncLock(async () => {
		const body: DeleteAccountRequest = {
			confirm: "delete-account",
			password: password || undefined,
		};
		try {
			await authedFetch("/api/account/delete", { method: "POST", body: JSON.stringify(body) });
		} catch (err) {
			const reason =
				err instanceof AuthedFetchError &&
				(err.status === 429 ? "rate_limited" : err.status === 403 && refusalReason(err.body));
			if (reason) throw new AccountDeletionRefusedError(reason);
			throw toSyncError(err);
		}
		await clearToken();
	});
}

function refusalReason(body: unknown): DeleteAccountRefusal | null {
	const reason = (body as { reason?: unknown } | null)?.reason;
	return isDeleteAccountRefusal(reason) ? reason : null;
}

/**
 * Tombstone every reading session for the current user on the server, which
 * every other device then drops on its next pull. A dedicated endpoint rather
 * than diff-on-push as for highlights/glossary: session pushes are incremental,
 * so an omitted row does not mean a deleted one.
 */
export async function wipeServerSessions(): Promise<void> {
	if (!(await isSyncReady())) return;
	await syncFetch("/api/sync/wipe-sessions", { method: "POST" });
}

/**
 * "Delete reading stats": tombstones every session, goal and speed test on the server, then
 * drops the local rows. Under the sync lock, so a pull already holding a response
 * from before the wipe cannot write the rows back. The push watermark stays:
 * nothing local is left to resend, and later sessions sort above it anyway.
 */
export async function wipeAllReadingStats(): Promise<void> {
	await withSyncLock(async () => {
		await wipeServerSessions();
		await queries.deleteAllReadingSessions();
		sittingCarries.clear();
		await queries.hardDeleteAllGoals();
		await queries.deleteAllSpeedTests();
	});
	requestReminderSync();
}

/** Tombstone a single reading session on the server. `wipeServerSessions` for one row. */
export async function deleteServerSession(sessionId: string): Promise<void> {
	if (!(await isSyncReady())) return;
	await postDeleteSession(sessionId);
}

async function postDeleteSession(sessionId: string): Promise<void> {
	await syncFetch("/api/sync/delete-session", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ sessionId }),
	});
}

/**
 * Tombstone many reading sessions on the server, in batches it accepts. A server
 * older than the batch endpoint gets the ids one by one.
 */
export async function deleteServerSessions(sessionIds: readonly string[]): Promise<void> {
	if (sessionIds.length === 0 || !(await isSyncReady())) return;
	for (let i = 0; i < sessionIds.length; i += DELETE_SESSIONS_BATCH_MAX) {
		const batch = sessionIds.slice(i, i + DELETE_SESSIONS_BATCH_MAX);
		try {
			await authedFetch("/api/sync/delete-sessions", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ sessionIds: batch }),
			});
		} catch (err) {
			if (!mayBeMissingRoute(err)) throw toSyncError(err);
			// No sync-ready check per id: a sign-out mid-loop must throw, not skip ids that then get deleted locally.
			for (const id of sessionIds.slice(i)) await postDeleteSession(id);
			return;
		}
	}
}

/**
 * A route the server lacks answers 404, but without CORS headers, so the native
 * app's cross-origin fetch sees only a TypeError. Offline looks the same; the
 * one-by-one fallback then fails on its first call.
 */
function mayBeMissingRoute(err: unknown): boolean {
	return (err instanceof AuthedFetchError && err.status === 404) || err instanceof TypeError;
}

/**
 * Delete reading sessions here and on the server, server first: a local-only
 * delete would come back on the next pull. Under the sync lock, so a pull that
 * fetched before the tombstones existed cannot write the rows back.
 */
export async function deleteReadingSessionsEverywhere(ids: readonly string[]): Promise<void> {
	if (ids.length === 0) return;
	await withSyncLock(async () => {
		await deleteServerSessions(ids);
		// Before the delete, as on pull: an open sitting must move to a new id first.
		notifySessionsDeleted(ids);
		await queries.deleteReadingSessions([...ids]);
	});
}

// ---------------------------------------------------------------------------
// Data mappers (Capacitor SQLite → API payload)
// ---------------------------------------------------------------------------

/**
 * Drop a blob the server would reject instead of sending it.
 *
 * Covers imported before import-time downscaling were embedded verbatim, so a
 * high-resolution one can exceed the schema cap on its own. The whole push is
 * validated in one pass, so sending it would 400 every other row in the batch.
 * A book that syncs without its cover is recoverable; a device that cannot sync
 * at all is not.
 */
function withinSyncLimit(value: string | null, max: number): string | null {
	if (value !== null && value.length > max) {
		log.warn("sync", `dropping oversized field (${value.length} chars, max ${max})`);
		return null;
	}
	return value;
}

export function bookToSync(book: Book, contentData?: BookContent | null): SyncBook {
	return {
		bookId: book.id,
		title: book.title,
		author: book.author,
		fileSize: book.size,
		wordCount: book.wordCount > 0 ? book.wordCount : null,
		wordPosition: book.wordPosition,
		source: book.source,
		catalogId: book.catalogId,
		sourceUrl: book.sourceUrl,
		seriesId: book.seriesId,
		chapterIndex: book.chapterIndex,
		chapterSourceUrl: book.chapterSourceUrl,
		chapterStatus: book.chapterStatus,
		deleted: book.deleted,
		// Chapter rows (seriesId set) are re-derivable from upstream so body
		// content / cover / TOC are skipped to save sync bytes.
		...(contentData && !book.deleted && !book.seriesId
			? {
					content: withinSyncLimit(contentData.content, MAX_SYNCED_CONTENT_BYTES),
					coverImage: withinSyncLimit(contentData.coverImage, MAX_SYNCED_COVER_CHARS),
					chapters: withinSyncLimit(contentData.chapters, MAX_SYNCED_JSON_CHARS),
					linkRanges: withinSyncLimit(contentData.linkRanges, MAX_SYNCED_JSON_CHARS),
				}
			: {}),
		finishedAt: book.finishedAt,
		addedAt: book.addedAt,
		firstSittingAt: book.firstSittingAt,
		tokenizerVersion: book.tokenizerVersion,
		// A tombstone carries no reader-written text, same rule as content above:
		// a deleted book's private notes have no business outliving it on a server.
		...(book.deleted
			? {}
			: {
					description: book.description,
					language: book.language,
					status: book.status,
					rating: book.rating,
					review: book.review,
					tags: book.tags,
					hideFromProfile: book.hideFromProfile,
					seriesName: book.seriesName,
					seriesIndex: book.seriesIndex,
				}),
		metadataUpdatedAt: book.metadataUpdatedAt,
		seriesUpdatedAt: book.seriesUpdatedAt,
		updatedAt: book.updatedAt,
	};
}

export function seriesToSync(s: Series): SyncSeries {
	return {
		seriesId: s.id,
		title: s.title,
		author: s.author,
		coverImage: s.coverImage,
		description: s.description,
		sourceUrl: s.sourceUrl,
		tocUrl: s.tocUrl,
		provider: s.provider as SyncSeries["provider"],
		lastCheckedAt: s.lastCheckedAt,
		createdAt: s.createdAt,
		deleted: s.deleted,
		updatedAt: s.updatedAt,
	};
}

export function shouldAdoptServerSettings(
	server: Pick<SyncSettings, "updatedAt">,
	local: Pick<Settings, "updatedAt">,
	isFirstPull: boolean,
): boolean {
	return isFirstPull || server.updatedAt > local.updatedAt;
}

async function adoptServerSettings(settings: SyncSettings): Promise<void> {
	await queries.saveSettings(pick(settings, SYNCED_SETTING_KEYS), settings.updatedAt);
}

if (import.meta.env.DEV) {
	exposeRemoteSettingsApply(async (patch) => {
		const local = settingsToSync(await queries.getSettings());
		await adoptServerSettings({ ...local, ...patch, updatedAt: Date.now() });
		await queryClient.invalidateQueries({ queryKey: settingsKeys.all });
	});
}

export function settingsToSync(s: Settings): SyncSettings {
	// Cast: SQLite columns widen enum fields to `string`; SyncSettings narrows
	// them to literal unions. Values originate from validated UI/Zod input.
	return { ...pick(s, SYNCED_SETTING_KEYS), updatedAt: s.updatedAt } as SyncSettings;
}

export function highlightToSync(h: Highlight): SyncHighlight {
	return {
		highlightId: h.id,
		bookId: h.bookId,
		startWord: h.startWord,
		startCharInWord: h.startCharInWord,
		endWord: h.endWord,
		endCharInWord: h.endCharInWord,
		color: h.color as SyncHighlight["color"],
		note: h.note,
		text: h.text,
		deleted: false,
		createdAt: h.createdAt,
		updatedAt: h.updatedAt,
	};
}

export function sessionToSync(s: ReadingSession): SyncReadingSession {
	return {
		sessionId: s.id,
		bookId: s.bookId,
		mode: s.mode,
		startedAt: s.startedAt,
		endedAt: s.endedAt,
		durationMs: s.durationMs,
		wordsRead: s.wordsRead,
		startWord: s.startWord,
		endWord: s.endWord,
		furthestWord: s.furthestWord,
		wpmAvg: s.wpmAvg,
		fontSize: s.fontSize,
		segmentWpm: s.segmentWpm,
		updatedAt: s.updatedAt,
	};
}

export function entryToSync(e: GlossaryEntry): SyncGlossaryEntry {
	return {
		entryId: e.id,
		bookId: e.bookId,
		label: e.label,
		notes: e.notes,
		color: e.color,
		hideMarker: e.hideMarker,
		deleted: false,
		createdAt: e.createdAt,
		updatedAt: e.updatedAt,
	};
}

export function goalToSync(g: ReadingGoal): SyncReadingGoal {
	return {
		goalId: g.id,
		bookId: g.bookId,
		mode: g.mode,
		status: g.status,
		startedAt: g.startedAt,
		startWord: g.startWord,
		planStartDate: g.planStartDate,
		planStartWord: g.planStartWord,
		targetDate: g.targetDate,
		dailyPercent: g.dailyPercent,
		dailyMinutes: g.dailyMinutes ?? null,
		carriedDaysMet: g.carriedDaysMet,
		completedAt: g.completedAt,
		reminderTime: g.reminderTime,
		deleted: g.deleted,
		createdAt: g.createdAt,
		updatedAt: g.updatedAt,
	};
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

/** Same reasoning as `partitionPushableSessions`: one bad row would 400 the whole push. */
export function pushableGoals(goals: ReadingGoal[], pushedBookIds: ReadonlySet<string>) {
	const rows = goals.filter((g) => pushedBookIds.has(g.bookId)).map(goalToSync);
	const pushable = rows.filter((row) => SyncReadingGoalSchema.safeParse(row).success);
	return { pushable, rejected: rows.length - pushable.length };
}

// ---------------------------------------------------------------------------
// Sync lock - prevents concurrent pull/push from racing
// ---------------------------------------------------------------------------

let _syncQueue: Promise<void> = Promise.resolve();

/** Also held by the backup export, so a pull cannot land between the rows it reads. */
export async function withSyncLock<T>(fn: () => Promise<T>): Promise<T> {
	const prev = _syncQueue;
	let resolve: (() => void) | undefined;
	_syncQueue = new Promise((r) => {
		resolve = r;
	});
	try {
		await prev;
		return await fn();
	} finally {
		resolve?.();
	}
}

// ---------------------------------------------------------------------------
// Pull (GET /api/sync → merge into local DB)
// ---------------------------------------------------------------------------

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
		firstSittingAt: serverBook.firstSittingAt ?? null,
		tokenizerVersion: serverBook.tokenizerVersion ?? 1,
		description: serverBook.description ?? null,
		language: serverBook.language ?? null,
		status: serverBook.status ?? null,
		rating: serverBook.rating ?? null,
		review: serverBook.review ?? null,
		tags: serverBook.tags ?? null,
		hideFromProfile: serverBook.hideFromProfile ?? false,
		seriesName: serverBook.seriesName ?? null,
		seriesIndex: serverBook.seriesIndex ?? null,
		seriesUpdatedAt: serverBook.seriesUpdatedAt ?? 0,
		originKey: serverBook.originKey ?? null,
		source: serverBook.source ?? null,
		catalogId: serverBook.catalogId ?? null,
		sourceUrl: serverBook.sourceUrl ?? null,
		deleted: false,
		seriesId: serverBook.seriesId ?? null,
		chapterIndex: serverBook.chapterIndex ?? null,
		chapterSourceUrl: serverBook.chapterSourceUrl ?? null,
		chapterStatus,
		chapterError: null,
	};
}

/** Returns the set of bookIds the server has content for. */
export async function pullSync(): Promise<Set<string>> {
	const serverHasContent = new Set<string>();
	if (!(await isSyncReady())) return serverHasContent;

	await withSyncLock(async () => {
		log("sync", "pulling...");

		// Tell server which books we already have (including local tombstones — server can skip content)
		const localBooks = await queries.getBooksForSync();
		const localBookMap = new Map(localBooks.map((b) => [b.id, b]));

		// Only standalone books carry content the server might omit; chapter rows
		// (seriesId set) and tombstones never have body content stored, so including
		// them in `have` is pointless and bloats the header. Heavy serial readers
		// can have 10k+ chapter rows — large enough to blow past HTTP/2's per-header
		// frame limit and trigger ERR_HTTP2_PROTOCOL_ERROR. (TASK-102)
		const haveHeader = localBooks
			.filter((b) => !b.seriesId && !b.deleted)
			.map((b) => b.id)
			.join(",");
		log("sync", `pull request haveCount=${localBooks.length} haveHeaderBytes=${haveHeader.length}`);

		const tombstonesSince = await getSessionTombstoneWatermark();
		const sentAt = Date.now();
		const res = await syncFetch(`/api/sync?sessionTombstonesSince=${tombstonesSince}`, {
			headers: {
				"X-Sync-Have": haveHeader,
				[SYNC_CAPABILITIES_HEADER]: formatSyncCapabilities(),
			},
		});
		const receivedAt = Date.now();
		const data: SyncResponse = await res.json();
		// Older servers send no serverTime; the offset then stays as it was.
		if (typeof data.serverTime === "number") {
			recordServerTime({ serverTime: data.serverTime, sentAt, receivedAt });
		}

		// The server tells us outright which books it stores content for. Older
		// servers omit the field; fall back to inferring it per book below.
		const authoritativeContentIds = data.contentBookIds;

		let changed = false;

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

		for (const serverBook of data.books) {
			const local = localBookMap.get(serverBook.bookId);

			// Server tombstone: hard-delete locally if present, then move on (no content needed).
			if (serverBook.deleted) {
				if (local) {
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
				if (serverBook.content || isChapter) {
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
				continue;
			}

			// Independent of the updatedAt gate: a finish recorded on another device
			// is a fact this one lacks, and it does not move the reading position.
			// The server already holds it, so claiming a newer revision here would
			// only shadow whatever else it has for us.
			if (serverBook.finishedAt != null && local.finishedAt == null) {
				await queries.updateBook(
					serverBook.bookId,
					{ finishedAt: serverBook.finishedAt },
					Date.now(),
					{ isDeviceLocal: true },
				);
				changed = true;
			}

			// Same as the finish above: a fact, merged earliest-wins on its own.
			if (
				serverBook.firstSittingAt != null &&
				(local.firstSittingAt == null || serverBook.firstSittingAt < local.firstSittingAt)
			) {
				await queries.markFirstSitting(serverBook.bookId, serverBook.firstSittingAt);
				changed = true;
			}

			// The origin key is the server's to assign and carries no revision: any
			// difference (first pull after the column landed, a rotated secret) is
			// adopted as is.
			if (serverBook.originKey && serverBook.originKey !== local.originKey) {
				await queries.updateBook(
					serverBook.bookId,
					{ originKey: serverBook.originKey },
					Date.now(),
					{ isDeviceLocal: true },
				);
				changed = true;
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
				changed = true;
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

		// --- Merge settings ---
		const [localSettings, hasAdoptedSettings] = await Promise.all([
			queries.getSettings(),
			hasAdoptedServerSettings(),
		]);
		if (
			data.settings &&
			shouldAdoptServerSettings(data.settings, localSettings, !hasAdoptedSettings)
		) {
			await adoptServerSettings(data.settings);
			changed = true;
		}
		if (!hasAdoptedSettings) await markServerSettingsAdopted();

		// --- Merge highlights ---
		if (localSettings.syncHighlights) {
			const localHighlights = await queries.getAllHighlights();
			const localHighlightMap = new Map(localHighlights.map((h) => [h.id, h]));

			for (const serverHL of data.highlights) {
				if (serverHL.deleted) {
					// Server says deleted - remove locally if exists
					if (localHighlightMap.has(serverHL.highlightId)) {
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
				} else if (serverHL.updatedAt > local.updatedAt) {
					// Server is newer - update locally
					await queries.updateHighlight(serverHL.highlightId, {
						color: serverHL.color,
						note: serverHL.note,
						updatedAt: serverHL.updatedAt,
					});
					changed = true;
				}
			}
		}

		// --- Merge glossary entries ---
		if (localSettings.syncGlossary) {
			const localEntries = await queries.getAllEntries();
			const localEntryMap = new Map(localEntries.map((e) => [e.id, e]));

			for (const serverEntry of data.glossaryEntries ?? []) {
				if (serverEntry.deleted) {
					if (localEntryMap.has(serverEntry.entryId)) {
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
						createdAt: serverEntry.createdAt,
						updatedAt: serverEntry.updatedAt,
					});
					changed = true;
				} else if (serverEntry.updatedAt > local.updatedAt) {
					await queries.updateEntry(serverEntry.entryId, {
						label: serverEntry.label,
						notes: serverEntry.notes,
						color: serverEntry.color,
						bookId: serverEntry.bookId,
						hideMarker: serverEntry.hideMarker,
						updatedAt: serverEntry.updatedAt,
					});
					changed = true;
				}
			}
		}

		// --- Merge reading sessions ---
		if (localSettings.syncStats) {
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
				await queries.upsertReadingSessions(incoming);
				changed = true;
			}
			if (data.deletedSessionIdsAsOf !== undefined) {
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
				if (merge.deletes.length > 0) await queries.hardDeleteSpeedTests(merge.deletes);
				if (merge.upserts.length > 0 || merge.deletes.length > 0) changed = true;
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
			if (merge.deletes.length > 0) await queries.hardDeleteGoals(merge.deletes);
			if (merge.upserts.length > 0 || merge.deletes.length > 0) {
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
			if (merge.deletes.length > 0) await queries.hardDeleteBookmarks(merge.deletes);
			if (merge.upserts.length > 0 || merge.deletes.length > 0) changed = true;
		}
		// Absent from an older server: leave the local wishlist alone.
		if (data.wishlist) {
			const merge = buildWishlistMerge(await queries.getAllWishlistForSync(), data.wishlist);
			if (merge.rejected > 0) {
				log("sync", `pull: skipped ${merge.rejected} malformed wishlist item(s)`);
			}
			if (merge.upserts.length > 0) await queries.upsertWishlist(merge.upserts);
			if (merge.deletes.length > 0) await queries.hardDeleteWishlist(merge.deletes);
			if (merge.upserts.length > 0 || merge.deletes.length > 0) changed = true;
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
			if (merge.collectionBooks.length > 0) {
				await queries.upsertCollectionBooks(merge.collectionBooks);
			}
			if (merge.collections.length > 0 || merge.collectionBooks.length > 0) changed = true;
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
			if (merge.shelves.length > 0) {
				await queries.upsertSmartShelves(merge.shelves);
				changed = true;
			}
		}
		// Positions may have moved past the finish on another device or a reader.
		await queries.completeFinishedGoals();

		if (authoritativeContentIds) {
			for (const id of authoritativeContentIds) serverHasContent.add(id);
		}
		// Persist so a debounced push that runs before the next pull still knows what
		// the server holds. Without this every push re-uploads the whole library.
		await setServerContentIds(serverHasContent);
		await reconcileQuotaBlock(data.contentQuota, serverHasContent, liveBookIds);
		await setWithheldBookCount(data.withheldBookCount);
		queryClient.invalidateQueries({ queryKey: syncKeys.all });

		// Invalidate React Query cache so UI reflects pulled changes
		if (changed) {
			queryClient.invalidateQueries({ queryKey: bookKeys.all });
			queryClient.invalidateQueries({ queryKey: settingsKeys.all });
			queryClient.invalidateQueries({ queryKey: glossaryKeys.all });
			queryClient.invalidateQueries({ queryKey: serialKeys.all });
			queryClient.invalidateQueries({ queryKey: readingSessionKeys.all });
			queryClient.invalidateQueries({ queryKey: statsKeys.all });
			// Not left to the invalidation alone: a query nobody is watching emits nothing more.
			requestReminderSync();
			// Pulled hints or collections can complete a series this device had only one book of.
			void scheduleSeriesReconcile();
		}

		log("sync", "pull complete");
	});

	return serverHasContent;
}

// ---------------------------------------------------------------------------
// Push (POST /api/sync with full snapshot)
// ---------------------------------------------------------------------------

/**
 * Pristine pending chapter rows carry zero user data (position=0, lastRead=null,
 * chapterStatus="pending"). They are pure TOC placeholders re-derivable from the
 * upstream provider via useChapterListSync, so there is nothing to sync.
 * commitChapter() always sets lastRead=now on any status transition, making this
 * a precise "never touched by the user" gate. Tombstones always pass through.
 */
export function shouldPushBook(b: Book): boolean {
	if (!b.seriesId || b.deleted) return true;
	return b.chapterStatus !== "pending" || b.wordPosition > 0 || b.lastRead !== null;
}

/**
 * Book ids whose body content still has to be uploaded. Tombstones and chapter
 * rows never carry content (see bookToSync), and anything the server already
 * stores is skipped. The server keeps its stored value when the field is absent.
 */
export function booksNeedingContent(
	books: Book[],
	serverContentIds: Set<string>,
	quotaBlockedIds: ReadonlySet<string> = new Set(),
): Set<string> {
	const ids = new Set<string>();
	for (const book of books) {
		if (book.deleted || book.seriesId || serverContentIds.has(book.id)) continue;
		if (quotaBlockedIds.has(book.id)) continue;
		ids.add(book.id);
	}
	return ids;
}

/** Schema cap on `readingSessions` in a single payload. */
const SESSIONS_CAP = 50_000;

/**
 * Reading sessions are NOT filtered by pushedBookIds. Rows must outlive the book
 * for all-time totals.
 *
 * Over the cap, take the OLDEST rows by `updatedAt`, the same field the watermark
 * advances on. Clipping by `startedAt` instead would drop rows sitting below the
 * batch maximum, and the watermark would then move past them so they could never
 * be selected again. Taking the oldest keeps the watermark monotone and leaves the
 * remainder above it for the next push.
 */
export function clipSessionsForPush<T extends { updatedAt: number }>(
	rows: T[],
	cap: number = SESSIONS_CAP,
): T[] {
	if (rows.length <= cap) return rows;
	return [...rows].sort((a, b) => a.updatedAt - b.updatedAt).slice(0, cap);
}

/**
 * Split rows the server will accept from rows it would reject.
 *
 * The server `safeParse`s the whole payload and 400s it, so a single malformed row
 * would otherwise fail every other row in the push, forever: the watermark only
 * advances on acceptance, so the same row is reselected and rejected on every retry.
 *
 * This closes that door for sessions only. The other payload arrays are neither
 * screened nor clipped client-side, so an over-cap highlight set or an over-long
 * book title still fails the whole batch the same way.
 */
export function partitionPushableSessions(rows: SyncReadingSession[]): {
	pushable: SyncReadingSession[];
	rejected: SyncReadingSession[];
} {
	const pushable: SyncReadingSession[] = [];
	const rejected: SyncReadingSession[] = [];
	for (const row of rows) {
		if (SyncReadingSessionSchema.safeParse(row).success) pushable.push(row);
		else rejected.push(row);
	}
	return { pushable, rejected };
}

/**
 * Highest `updatedAt` among the pushed rows, never moving backwards and never past
 * this device's clock.
 *
 * The clamp matters: sessions pulled from another device keep that device's
 * `updatedAt` (see the pull merge), so a peer running fast would otherwise push the
 * watermark into the future. Every session recorded here until real time caught up
 * would sort below it and never be uploaded at all.
 */
export function nextSessionWatermark(
	rows: { updatedAt: number }[],
	current: number,
	nowMs: number = Date.now(),
): number {
	let max = current;
	for (const row of rows) if (row.updatedAt > max) max = row.updatedAt;
	return Math.min(max, Math.max(current, nowMs));
}

/**
 * @param serverHasContent bookIds the server already has content for, whose content
 * is omitted. Defaults to the persisted cache rather than an empty set:
 * an empty set means "the server has nothing", which re-uploads the entire library.
 */
export async function pushSync(serverHasContent?: Set<string>): Promise<void> {
	reportBooksNotBackedUp(await push(serverHasContent));
}

/** @returns books refused for lack of room that the user has not been told about yet. */
async function push(serverHasContent?: Set<string>): Promise<NotBackedUpBook[]> {
	if (!(await isSyncReady())) return [];

	let notBackedUp: NotBackedUpBook[] = [];
	await withSyncLock(async () => {
		log("sync", "pushing...");

		// Read inside the lock: a queued push must see what the one ahead of it just
		// committed, or it re-uploads the same content and resends the same sessions.
		const knownContentIds = serverHasContent ?? (await getServerContentIds());
		const sessionWatermark = await getSessionPushWatermark();
		// Until the account's settings have been pulled, the local row is install
		// defaults; pushing it would overwrite what the account holds.
		const hasAdoptedSettings = await hasAdoptedServerSettings();

		const [
			books,
			settings,
			highlights,
			glossaryEntries,
			seriesRows,
			readingSessionsRows,
			goals,
			collectionRows,
			collectionBookRows,
			smartShelfRows,
			bookmarkRows,
			wishlistRows,
			speedTestRows,
		] = await Promise.all([
			queries.getBooksForSync(),
			queries.getSettings(),
			queries.getAllHighlights(),
			queries.getAllEntries(),
			queries.getSeriesForSync(),
			queries.getReadingSessionsSince(sessionWatermark),
			queries.getAllGoalsForSync(),
			queries.getAllCollectionsForSync(),
			queries.getAllCollectionBooksForSync(),
			queries.getAllSmartShelvesForSync(),
			queries.getAllBookmarksForSync(),
			queries.getAllWishlistForSync(),
			queries.getSpeedTests(),
		]);

		// Pristine pending chapter rows carry zero user data and are excluded from the
		// push payload — they will be recreated on any device via useChapterListSync.
		const pushable = books.filter(shouldPushBook);
		// Oversized books are local-only: their content/wordIndex exceed the bridge +
		// server limits, so they never leave the importing device. Their highlights and
		// glossary entries drop out automatically below (filtered by pushedBookIds);
		// reading sessions intentionally outlive the book, as for deletions.
		const booksForPush = pushable.filter(isSyncEligible);
		const pushedBookIds = new Set(booksForPush.map((book) => book.id));
		const filteredOut = books.length - pushable.length;
		if (filteredOut > 0) log("sync", `push: excluded ${filteredOut} pristine pending chapter rows`);
		const localOnly = pushable.length - booksForPush.length;
		if (localOnly > 0)
			log("sync", `push: excluded ${localOnly} local-only books (too large to sync)`);

		// Reading content back out of SQLite costs a bridge round-trip per 512 KB
		// chunk, so only books the server is actually missing are touched.
		const quotaBlockedIds = new Set(Object.keys((await getQuotaBlock())?.books ?? {}));
		const needContent = booksNeedingContent(booksForPush, knownContentIds, quotaBlockedIds);
		// Ids whose content actually made it into the payload. A missing content row
		// yields no content, and recording it as uploaded would tell every later push
		// the server has a body it never received.
		const uploadedContentIds = new Set<string>();
		const booksWithContent = await Promise.all(
			booksForPush.map(async (book) => {
				if (!needContent.has(book.id)) return bookToSync(book);
				const contentData = await queries.getBookContent(book.id);
				if (contentData) uploadedContentIds.add(book.id);
				return bookToSync(book, contentData);
			}),
		);

		const clippedSessions = clipSessionsForPush(readingSessionsRows);
		const { pushable: sessionsForPush, rejected: rejectedSessions } = partitionPushableSessions(
			clippedSessions.map(sessionToSync),
		);
		if (rejectedSessions.length > 0) {
			// Ids, not just a count: a rejected row stays local, and this is the only
			// way to find out which one. `resetSessionPushWatermark` re-offers them
			// all if a schema change later makes them acceptable.
			log(
				"sync",
				`push: dropped ${rejectedSessions.length} malformed session(s), ids=[${rejectedSessions
					.map((row) => row.sessionId)
					.join(",")}]`,
			);
		}

		const goalsForPush = pushableGoals(goals, pushedBookIds);
		if (goalsForPush.rejected > 0) {
			log("sync", `push: dropped ${goalsForPush.rejected} malformed goal(s)`);
		}

		const collectionsForPush = pushableCollections({
			collections: collectionRows,
			collectionBooks: collectionBookRows,
		});
		if (collectionsForPush.rejected > 0) {
			log("sync", `push: dropped ${collectionsForPush.rejected} malformed collection row(s)`);
		}

		const shelvesForPush = pushableSmartShelves(smartShelfRows);
		if (shelvesForPush.rejected > 0) {
			log("sync", `push: dropped ${shelvesForPush.rejected} malformed smart shelf row(s)`);
		}

		const bookmarksForPush = pushableBookmarks(bookmarkRows, pushedBookIds);
		if (bookmarksForPush.rejected > 0) {
			log("sync", `push: dropped ${bookmarksForPush.rejected} malformed bookmark(s)`);
		}

		const speedTestsForPush = pushableSpeedTests(speedTestRows);
		if (speedTestsForPush.rejected > 0) {
			log("sync", `push: dropped ${speedTestsForPush.rejected} malformed speed test(s)`);
		}
		const wishlistForPush = pushableWishlist(wishlistRows);
		if (wishlistForPush.rejected > 0) {
			log("sync", `push: dropped ${wishlistForPush.rejected} malformed wishlist item(s)`);
		}

		const payload: SyncPayload = {
			books: booksWithContent,
			settings: hasAdoptedSettings ? settingsToSync(settings) : null,
			highlights: settings.syncHighlights
				? highlights.filter((highlight) => pushedBookIds.has(highlight.bookId)).map(highlightToSync)
				: [],
			glossaryEntries: settings.syncGlossary
				? glossaryEntries
						.filter((entry) => entry.bookId === null || pushedBookIds.has(entry.bookId))
						.map(entryToSync)
				: [],
			series: seriesRows.map(seriesToSync),
			readingSessions: settings.syncStats ? sessionsForPush : [],
			readingGoals: goalsForPush.pushable,
			collections: collectionsForPush.collections,
			collectionBooks: collectionsForPush.collectionBooks,
			smartShelves: shelvesForPush.shelves,
			bookmarks: bookmarksForPush.bookmarks,
			wishlist: wishlistForPush.wishlist,
			// Omitted with stats sync off, so the server keeps what it holds.
			speedTests: settings.syncStats ? speedTestsForPush.speedTests : undefined,
		};

		// Diagnostics for the >5000 books cap — log composition so we can see what's
		// driving the count (chapter rows from large serials vs. standalone imports).
		// (TASK-102)
		const chapterRowCount = booksWithContent.filter((b) => b.seriesId).length;
		const standaloneCount = booksWithContent.length - chapterRowCount;
		const chaptersPerSeries = new Map<string, number>();
		for (const b of booksWithContent) {
			if (b.seriesId)
				chaptersPerSeries.set(b.seriesId, (chaptersPerSeries.get(b.seriesId) ?? 0) + 1);
		}
		const topSeries = [...chaptersPerSeries.entries()]
			.sort((a, b) => b[1] - a[1])
			.slice(0, 5)
			.map(([id, n]) => `${id}:${n}`);
		const body = JSON.stringify(payload);
		log(
			"sync",
			`push payload books=${booksWithContent.length} standalone=${standaloneCount} chapterRows=${chapterRowCount} contentUploads=${uploadedContentIds.size} highlights=${payload.highlights.length} glossaryEntries=${payload.glossaryEntries.length} series=${payload.series?.length ?? 0} readingSessions=${payload.readingSessions?.length ?? 0} readingGoals=${goalsForPush.pushable.length} collections=${collectionsForPush.collections.length} collectionBooks=${collectionsForPush.collectionBooks.length} bookmarks=${bookmarksForPush.bookmarks.length} wishlist=${wishlistForPush.wishlist.length} bodyBytes=${body.length} topSeries=[${topSeries.join(",")}]`,
		);

		const { quotaRejection, stamps } = await postPush(body);
		// The server has committed: a failed adopt must not skip the bookkeeping below.
		if (stamps) {
			await adoptPushStamps(payload, stamps).catch((err) =>
				log.error("sync", "push: could not adopt the server's stamps", err),
			);
		}
		if (quotaRejection) {
			for (const id of quotaRejection.rejectedContentBookIds) uploadedContentIds.delete(id);
			const unreported = new Set(await recordQuotaRejection(quotaRejection));
			notBackedUp = booksForPush
				.filter((book) => unreported.has(book.id))
				.map((book) => ({ id: book.id, title: book.title }));
		}

		// Only after the server has accepted them: a failed push must not convince the
		// next one that content is already stored, or that sessions were delivered.
		if (uploadedContentIds.size > 0) {
			await addServerContentIds(uploadedContentIds);
			await forgetReported(uploadedContentIds);
		}
		if (settings.syncStats && clippedSessions.length > 0) {
			await Preferences.set({
				key: SESSIONS_PUSHED_KEY,
				value: String(nextSessionWatermark(clippedSessions, sessionWatermark)),
			});
		}

		await Preferences.set({
			key: LAST_SYNCED_KEY,
			value: String(Date.now()),
		});

		queryClient.invalidateQueries({ queryKey: syncKeys.cloudStorage });
		log("sync", "push complete");
	});
	return notBackedUp;
}

// ---------------------------------------------------------------------------
// Full sync (pull then push)
// ---------------------------------------------------------------------------

/**
 * @param reportNotBackedUp false when the caller tells the user about every
 * blocked book itself, as a manual sync does.
 */
export async function fullSync({ reportNotBackedUp = true } = {}): Promise<void> {
	const serverHasContent = await pullSync();
	const notBackedUp = await push(serverHasContent);
	if (reportNotBackedUp) reportBooksNotBackedUp(notBackedUp);
}

// ---------------------------------------------------------------------------
// Debounced push - callable from mutation hooks
// ---------------------------------------------------------------------------

let _pushTimer: ReturnType<typeof setTimeout> | null = null;

export function scheduleSyncPush(delayMs = 2000): void {
	if (!SYNC_ENABLED) return;

	if (_pushTimer) clearTimeout(_pushTimer);
	_pushTimer = setTimeout(() => {
		_pushTimer = null;
		pushSync().catch((err) => log.error("sync", "debounced push failed:", err));
	}, delayMs);
}
