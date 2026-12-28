import { Preferences } from "@capacitor/preferences";
import {
	BOOK_CUSTOM_COVER_MAX_CHARS,
	bookPictureKey,
	type ContentQuotaExceeded,
	DELETE_ACCOUNT_REFUSAL_MESSAGES,
	DELETE_SESSIONS_BATCH_MAX,
	type DeleteAccountRefusal,
	type DeleteAccountRequest,
	DeletedSessionIdsSchema,
	formatHavePictures,
	formatHaveRevs,
	formatSyncCapabilities,
	GLOSSARY_IMAGE_MAX_CHARS,
	type HavePictures,
	isDeleteAccountRefusal,
	isInlineImage,
	isRevisionRefusal,
	isSyncEligible,
	MAX_SYNCED_CONTENT_BYTES,
	MAX_SYNCED_COVER_CHARS,
	MAX_SYNCED_JSON_CHARS,
	MAX_SYNCED_MARKUP_CHARS,
	originalFormatFor,
	pageBookEntryIssue,
	parsePageOptions,
	pick,
	type RevisionRefusal,
	SHA256_HEX,
	SYNC_CAPABILITIES_HEADER,
	SYNC_HAVE_PICTURES_HEADER,
	SYNC_HAVE_REVS_HEADER,
	SYNCED_SETTING_KEYS,
	type SyncBook,
	type SyncGlossaryEntry,
	type SyncHighlight,
	type SyncPageMark,
	type SyncPageMarksPage,
	type SyncPageMarksPushAnswer,
	type SyncPayload,
	type SyncPullBody,
	type SyncPushStamps,
	SyncPushStampsSchema,
	type SyncReadingGoal,
	SyncReadingGoalSchema,
	type SyncReadingSession,
	SyncReadingSessionSchema,
	type SyncResponse,
	type SyncSeries,
	type SyncSettings,
	serverKeepsRevisions,
	serverMovesPlaces,
	serverReadsAllOriginalFormats,
	serverSendsPictureDelta,
	serverSharesConnectors,
	serverSharesHighlights,
	serverTakesCollectionEntries,
	serverTakesConnectors,
	serverTakesFolderWatch,
	serverTakesPageBooks,
	serverYieldsTextOriginals,
	takesPageMarks,
	unitOf,
} from "@lesefluss/core";
import { exposeRemoteSettingsApply } from "../../test-hooks/sync";
import { log } from "../../utils/log";
import { isNetworkError } from "../../utils/network-error";
import { AuthedFetchError, type AuthedFetchOptions, authedFetch } from "../authed-fetch";
import { blobBackend } from "../blobs";
import { stopImports } from "../connectors/running-imports";
import { bookKeys, settingsKeys, syncKeys } from "../db/hooks/query-keys";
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
import { fillMissingHighlightTexts } from "../highlight-text";
import { shiftPendingStamps } from "../pending-position";
import { flushOpenPositions } from "../position-flush";
import { reportLoweredRevision } from "../position-revisions";
import { clearDeliveredPushes, unregisterPush } from "../push";
import { queryClient } from "../query-client";
import { sittingCarries } from "../reading-sessions/carry";
import { notifySessionsDeleted } from "../reading-sessions/deleted";
import { textIndex } from "../search/text-index";
import { getSecretStore } from "../secure-store";
import { reportEvent } from "../telemetry";
import { adoptServerSettings, applySnapshot, invalidateMergedData } from "./apply-snapshot";
import { SYNC_URL } from "./auth-client";
import { scheduleBlobUpload } from "./blobs";
import { pushableBookmarks } from "./bookmark-sync";
import { type NotBackedUpBook, reportBooksNotBackedUp } from "./cloud-storage";
import { reportRefusedCollectionCovers } from "./collection-cover-refusal";
import { pushableCollectionEntries, pushableCollections } from "./collection-sync";
import { pushableConnectors } from "./connector-sync";
import {
	forgetReported,
	getQuotaBlock,
	isContentQuotaExceeded,
	reconcileQuotaBlock,
	recordQuotaRejection,
} from "./content-quota";
import { pushableCustomThemes } from "./custom-theme-sync";
import {
	hasReadyLocalRevisions,
	isLocalRevisionReady,
	type LocalRevision,
	localRevisions,
	markLocalRevisionRefused,
} from "./local-revisions";
import { getMergedLists, setMergedLists } from "./merged-lists";
import { pullPageMarks, pushPageMarks } from "./page-mark-sync";
import { type BookRevise, revisePayload, takeInRevision } from "./revise";
import { pullWhenHeldBookFreed, takeInPushedLocalRevision } from "./revision-intake";
import { pushableSavedMixes } from "./saved-mix-sync";
import {
	aheadOnFirstMeasurement,
	isClockUnmeasured,
	markFirstMeasurement,
	recordServerTime,
} from "./server-clock";
import {
	addServerContentIds,
	getServerContentIds,
	setServerContentIds,
} from "./server-content-cache";
import { ServerOlderError, setServerOlder } from "./server-older";
import {
	getServerPictures,
	getServerSendsPictureDelta,
	localPictures,
	serverPicturesAfterPull,
	serverPicturesAfterPush,
	setServerPictures,
	setServerSendsPictureDelta,
	withoutHeldPictures,
} from "./server-pictures";
import {
	getServerMovesPlaces,
	serverMovesPlacesNow,
	setServerMovesPlaces,
} from "./server-place-moves";
import { setServerSharesConnectors, setServerSharesHighlights } from "./server-shares";
import { setServerYieldsTextOriginals } from "./server-text-originals";
import {
	clearToken,
	endUnstoredSession,
	forgetCompletedPull,
	getSessionPushWatermark,
	getSessionTombstoneWatermark,
	getToken,
	hasAdoptedServerSettings,
	hasCompletedPull,
	isSyncReady,
	markPullCompleted,
	SESSIONS_PUSHED_KEY,
	SYNC_ENABLED,
} from "./session";
import { pushableSmartShelves } from "./smart-shelf-sync";
import { pushableSpeedTests } from "./speed-test-sync";
import { recordSyncFailure, recordSyncSuccess, SyncRequestError } from "./sync-health";
import { pushableWishlist } from "./wishlist-sync";
import { getWithheldBooks, setWithheldBooks } from "./withheld-books";

export {
	buildBookRowFromServer,
	buildGoalMerge,
	lastReadBackfill,
	seededLastRead,
	shouldAdoptServerSettings,
} from "./apply-snapshot";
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
export {
	runHandoffSignIn,
	sessionTokenFromCallback,
} from "./mobile-handoff";
export { PasswordResetError, requestPasswordReset } from "./password-reset";
export { PasswordSignInError, signInWithPassword } from "./password-sign-in";
export {
	PASTED_CODE_MESSAGES,
	PastedCodeError,
	parsePastedCode,
	redeemPastedCode,
} from "./pasted-code";
export { loadServerClockOffset } from "./server-clock";
export { dismissServerOlderNotice, getServerOlder, ServerOlderError } from "./server-older";
export {
	adoptSyncIdentity,
	beginAuthLoginHandoff,
	consumeAuthLoginHandoffState,
	consumeAuthLoginVerifier,
	finalizeVerifiedAuthLoginHandoff,
	getToken,
	getUserEmail,
	IS_WEB_BUILD,
	NATIVE_SYNC_ENABLED,
	onSessionLost,
	resetSessionPushWatermark,
	resetSessionTombstoneWatermark,
	SYNC_ENABLED,
} from "./session";
export { SIGN_IN_FAILED_MESSAGE } from "./sign-in-copy";
export { webSignInHref } from "./web-sign-in";
export { dismissWithheldNotice, getWithheldBooks } from "./withheld-books";

const PENDING_SIGN_OUT_KEY = "sync_pending_sign_out";

export async function signOut(): Promise<void> {
	// A book landing after the token is gone would push into whoever signs in next.
	await stopImports();
	const token = await getToken();
	unregisterPush().catch((err) => log.warn("push", "unregister failed:", err));
	clearDeliveredPushes().catch((err) => log.warn("push", "clearing notifications failed:", err));
	await sendLastPositions();
	// Behind the sync lock: a push in flight persists what the server now holds once
	// it resolves, which would write this account's caches straight back after the
	// clear and hand them to whoever signs in next.
	await withSyncLock(clearToken);
	if (token && SYNC_URL) {
		try {
			await getSecretStore().set(
				PENDING_SIGN_OUT_KEY,
				JSON.stringify([...(await pendingSignOuts()), token]),
			);
		} catch (err) {
			log.warn("sync", "keeping the sign-out to retry failed:", err);
			endUnstoredSession(token);
		}
		retryPendingSignOut().catch((err) => log.warn("sync", "pending sign-out retry failed:", err));
	}
}

const SIGN_OUT_FLUSH_MS = 2000;
const SIGN_OUT_PUSH_MS = 5000;

/**
 * The open reader's word goes through the position writer and out to the account
 * before the token is dropped, so the account keeps where the user stopped.
 * Bounded and best-effort: sign-out never waits on a slow or failing server.
 */
async function sendLastPositions(): Promise<void> {
	await flushOpenPositions(SIGN_OUT_FLUSH_MS);
	cancelScheduledPush();
	let timer: ReturnType<typeof setTimeout> | undefined;
	await Promise.race([
		pushSync().catch((err) => log.warn("sync", "push before sign-out failed:", err)),
		new Promise<void>((resolve) => {
			timer = setTimeout(resolve, SIGN_OUT_PUSH_MS);
		}),
	]);
	clearTimeout(timer);
}

async function pendingSignOuts(): Promise<string[]> {
	const value = await getSecretStore().get(PENDING_SIGN_OUT_KEY);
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
		await getSecretStore().set(PENDING_SIGN_OUT_KEY, JSON.stringify(next));
	} else {
		await getSecretStore().remove(PENDING_SIGN_OUT_KEY);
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

/**
 * Above this the have-lists go in a POST body: Node refuses all headers of a
 * request past 16 KiB, and several hundred revised books reach that.
 */
const HAVE_HEADERS_BUDGET = 6 * 1024;

function pullFetch(
	tombstonesSince: number,
	have: string[],
	haveRevs: string,
	havePictures: string,
	signal?: AbortSignal,
): Promise<Response> {
	const query = `sessionTombstonesSince=${tombstonesSince}`;
	const capabilities = { [SYNC_CAPABILITIES_HEADER]: formatSyncCapabilities() };
	const haveHeader = have.join(",");
	if (haveHeader.length + haveRevs.length + havePictures.length <= HAVE_HEADERS_BUDGET) {
		return syncFetch(`/api/sync?${query}`, {
			headers: {
				"X-Sync-Have": haveHeader,
				[SYNC_HAVE_REVS_HEADER]: haveRevs,
				...(havePictures && { [SYNC_HAVE_PICTURES_HEADER]: havePictures }),
				...capabilities,
			},
			signal,
		});
	}
	return syncFetch(`/api/sync/pull?${query}`, {
		method: "POST",
		headers: capabilities,
		body: JSON.stringify({ have, haveRevs, havePictures } satisfies SyncPullBody),
		signal,
	});
}

function fetchPageMarksPage(since: number | null, after: string | null) {
	const query = new URLSearchParams();
	if (since !== null) query.set("since", String(since));
	if (after !== null) query.set("after", after);
	return syncFetch(`/api/sync/page-marks?${query}`, {
		headers: { [SYNC_CAPABILITIES_HEADER]: formatSyncCapabilities() },
	}).then((res) => res.json() as Promise<SyncPageMarksPage>);
}

function postPageMarks(marks: SyncPageMark[]) {
	return syncFetch("/api/sync/page-marks", {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			[SYNC_CAPABILITIES_HEADER]: formatSyncCapabilities(),
		},
		body: JSON.stringify({ marks }),
	}).then((res) => res.json() as Promise<SyncPageMarksPushAnswer>);
}

function toSyncError(err: unknown): unknown {
	return err instanceof AuthedFetchError ? new SyncRequestError(err.status, err.text) : err;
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

/** `customCover`: the picked picture to send, null for a reset; left out, no cover goes. */
export function bookToSync(
	book: Book,
	contentData?: BookContent | null,
	customCover?: string | null,
): SyncBook {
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
		...storagePlaceToSync(book),
		seriesId: book.seriesId,
		chapterIndex: book.chapterIndex,
		chapterSourceUrl: book.chapterSourceUrl,
		chapterStatus: book.chapterStatus,
		deleted: book.deleted,
		// Chapter rows (seriesId set) are re-derivable from upstream so body
		// content / cover / TOC are skipped to save sync bytes.
		...(contentData && !book.deleted && !book.seriesId && unitOf(book) === "page"
			? {
					content: "",
					coverImage: withinSyncLimit(contentData.coverImage, MAX_SYNCED_COVER_CHARS),
					chapters: null,
					linkRanges: null,
					markup: null,
				}
			: contentData && !book.deleted && !book.seriesId
				? {
						content: withinSyncLimit(contentData.content, MAX_SYNCED_CONTENT_BYTES),
						coverImage: withinSyncLimit(contentData.coverImage, MAX_SYNCED_COVER_CHARS),
						chapters: withinSyncLimit(contentData.chapters, MAX_SYNCED_JSON_CHARS),
						linkRanges: withinSyncLimit(contentData.linkRanges, MAX_SYNCED_JSON_CHARS),
						// Content without its markup clears the server's, so a plain text never keeps another's styling.
						markup: withinSyncLimit(contentData.markup, MAX_SYNCED_MARKUP_CHARS),
					}
				: {}),
		finishedAt: book.finishedAt,
		finishedUpdatedAt: book.finishedUpdatedAt,
		addedAt: book.addedAt,
		firstSittingAt: book.firstSittingAt,
		tokenizerVersion: book.tokenizerVersion,
		// The revision every anchor of this entry counts words in.
		contentRev: book.contentRev,
		...(book.contentHash ? { contentHash: book.contentHash } : {}),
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
					seriesVolume: book.seriesVolume,
				}),
		metadataUpdatedAt: book.metadataUpdatedAt,
		seriesUpdatedAt: book.seriesUpdatedAt,
		...pageBookToSync(book),
		...customCoverToSync(book, customCover),
		...(book.deleted && book.mergedInto && unitOf(book) === "page"
			? { mergedInto: book.mergedInto }
			: {}),
		updatedAt: book.updatedAt,
	};
}

/** Each book whose place the push carried with its revision, and that place's connection (null: cleared). */
type PushedPlaces = ReadonlyMap<string, string | null>;

/** Lazily: the removals reach into connectors and originals, which import sync. */
function freeMovedBooksOldCopies(pushed: PushedPlaces): void {
	void import("../files/pending-removals")
		.then((removals) => removals.runPendingRemovals(pushed))
		.catch((err) => log.warn("sync", "freeing moved books' old copies failed:", err));
	void import("../files/move-out")
		.then((moves) => moves.finishPendingLeaves())
		.catch((err) => log.warn("sync", "finishing moves into Lesefluss cloud failed:", err));
}

/** A moved place travels with its revision, a cleared one as a null pair, only to a server that takes them. */
function storagePlaceToSync(
	book: Book,
): Pick<SyncBook, "sourceConnectorId" | "sourcePath" | "placeUpdatedAt"> {
	const placed = !!book.sourceConnectorId && !!book.sourcePath;
	if (serverMovesPlacesNow() && book.placeUpdatedAt > 0 && !book.isCopy) {
		return {
			sourceConnectorId: placed ? book.sourceConnectorId : null,
			sourcePath: placed ? book.sourcePath : null,
			placeUpdatedAt: book.placeUpdatedAt,
		};
	}
	return placed ? { sourceConnectorId: book.sourceConnectorId, sourcePath: book.sourcePath } : {};
}

/**
 * The reader's picked cover, only once picked or reset. One the schema would refuse
 * stays local rather than failing the whole push; a tombstone sends no picture.
 */
export function customCoverToSync(
	book: Pick<Book, "customCoverUpdatedAt" | "deleted">,
	cover: string | null | undefined,
): Pick<SyncBook, "customCover" | "customCoverUpdatedAt"> {
	if (cover === undefined || book.deleted || !(book.customCoverUpdatedAt > 0)) return {};
	if (cover !== null && !isInlineImage(cover, BOOK_CUSTOM_COVER_MAX_CHARS)) return {};
	return { customCover: cover, customCoverUpdatedAt: book.customCoverUpdatedAt };
}

/**
 * The picked covers the server does not hold at this device's revision, read
 * only for those: null for a reset. The rest stay out of the push.
 */
export async function coversToPush(
	books: readonly Book[],
	held: ReadonlyMap<string, string>,
): Promise<Map<string, string | null>> {
	const ids = books
		.filter(
			(book) =>
				!book.deleted &&
				book.customCoverUpdatedAt > 0 &&
				held.get(bookPictureKey(book.id)) !== String(book.customCoverUpdatedAt),
		)
		.map((book) => book.id);
	if (ids.length === 0) return new Map();
	const images = await queries.getCustomCovers(ids);
	return new Map(ids.map((id) => [id, images.get(id) ?? null]));
}

/** The page-book fields, each only when the server would take it: one bad field refuses the whole push. */
function pageBookToSync(
	book: Book,
): Pick<
	SyncBook,
	"positionUnit" | "sourceSha256" | "originalFormat" | "pageOptions" | "pageOptionsUpdatedAt"
> {
	const format = originalFormatFor(
		book.originalFormat?.toLowerCase(),
		_serverReadsAllOriginalFormats,
	);
	const options = parsePageOptions(book.pageOptions);
	// Unreadable local options would reach the server as a reset of every device's options.
	const sendsOptions = book.pageOptionsUpdatedAt > 0 && (options !== null || !book.pageOptions);
	return {
		positionUnit: unitOf(book),
		...(book.sourceSha256 && SHA256_HEX.test(book.sourceSha256)
			? { sourceSha256: book.sourceSha256 }
			: {}),
		...(format ? { originalFormat: format } : {}),
		...(sendsOptions
			? {
					pageOptions: options,
					pageOptionsUpdatedAt: book.pageOptionsUpdatedAt,
				}
			: {}),
	};
}

/** Read from the last pull: a push only ever follows one in the same session. */
let _serverTakesPageBooks = false;

export function _setServerTakesPageBooksForTests(value: boolean): void {
	_serverTakesPageBooks = value;
}

/** As `_serverTakesPageBooks`: an older server refuses the whole push for one format it doesn't know. */
let _serverReadsAllOriginalFormats = false;

export function _setServerReadsAllOriginalFormatsForTests(value: boolean): void {
	_serverReadsAllOriginalFormats = value;
}

/** As `_serverTakesPageBooks`: an older server would take the push and drop the entries. */
let _serverTakesCollectionEntries = false;

export function _setServerTakesCollectionEntriesForTests(value: boolean): void {
	_serverTakesCollectionEntries = value;
}

/** As `_serverTakesCollectionEntries`: an older server has no page marks route. */
let _serverTakesPageMarks = false;

export function _setServerTakesPageMarksForTests(value: boolean): void {
	_serverTakesPageMarks = value;
}

/** As `_serverTakesCollectionEntries`. */
let _serverTakesConnectors = false;

export function _setServerTakesConnectorsForTests(value: boolean): void {
	_serverTakesConnectors = value;
}

export { _setServerMovesPlacesForTests } from "./server-place-moves";

/** As `_serverTakesCollectionEntries`. */
let _serverTakesFolderWatch = false;

export function _setServerTakesFolderWatchForTests(value: boolean): void {
	_serverTakesFolderWatch = value;
}

/**
 * A server without the capability would store a page book's pages as words,
 * and an entry it would refuse fails the whole push: either stays on this
 * device until it can sync.
 */
export function isPushablePageBook(book: Book): boolean {
	if (unitOf(book) !== "page") return true;
	if (!_serverTakesPageBooks) return false;
	const issue = pageBookEntryIssue({
		positionUnit: "page",
		wordCount: book.wordCount,
		wordPosition: book.wordPosition,
		seriesId: book.seriesId,
	});
	if (issue) log.warn("sync", `push: keeping page book ${book.id} local (${issue})`);
	return issue === null;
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
	return {
		...pick(s, SYNCED_SETTING_KEYS),
		// Left out while never set, so this device cannot blank the mix another one made.
		ambienceMix: s.ambienceMix ?? undefined,
		updatedAt: s.updatedAt,
	} as SyncSettings;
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
		// One the schema would refuse stays local rather than failing the whole push.
		...(e.image === null || isInlineImage(e.image, GLOSSARY_IMAGE_MAX_CHARS)
			? { image: e.image }
			: {}),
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

/** One holder at a time: anything that reads or writes the library as one snapshot takes it. */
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

/** Returns the set of bookIds the server has content for. */
export async function pullSync(): Promise<Set<string>> {
	const serverHasContent = new Set<string>();
	if (!(await isSyncReady())) return serverHasContent;

	await withSyncLock(async () => {
		log("sync", "pulling...");

		// Tell server which books we already have (including local tombstones — server can skip content)
		let [localBooks, hasAdoptedSettings, localEntries] = await Promise.all([
			queries.getBooksForSync(),
			hasAdoptedServerSettings(),
			queries.getAllEntries(),
		]);

		// Only standalone books carry content the server might omit; chapter rows
		// (seriesId set) and tombstones never have body content stored, so including
		// them in `have` is pointless and bloats the header. Heavy serial readers
		// can have 10k+ chapter rows — large enough to blow past HTTP/2's per-header
		// frame limit and trigger ERR_HTTP2_PROTOCOL_ERROR. (TASK-102)
		const haveBooks = localBooks.filter((b) => !b.seriesId && !b.deleted);
		const have = haveBooks.map((b) => b.id);
		const haveRevs = formatHaveRevs(haveBooks, new Set((await localRevisions()).keys()));
		const listedPictures: HavePictures = (await getServerSendsPictureDelta())
			? localPictures(localBooks, localEntries)
			: new Map();
		const havePictures = formatHavePictures(listedPictures);
		log(
			"sync",
			`pull request haveCount=${have.length} haveRevsBytes=${haveRevs.length} havePicturesBytes=${havePictures.length}`,
		);

		const tombstonesSince = await getSessionTombstoneWatermark();
		const sentAt = Date.now();
		const res = await pullFetch(tombstonesSince, have, haveRevs, havePictures).catch(
			async (err: unknown) => {
				// A server rolled back to 3.0 refuses the header at preflight, so no later pull could clear the flag.
				if (havePictures && isNetworkError(err)) await setServerSendsPictureDelta(false);
				throw err;
			},
		);
		const receivedAt = Date.now();
		const data: SyncResponse = await res.json();
		// Before anything of the answer lands: an older server's positions and texts count other words.
		await setServerOlder(!serverKeepsRevisions(data.serverCapabilities));
		void queryClient.invalidateQueries({ queryKey: syncKeys.serverOlder });
		if (!serverKeepsRevisions(data.serverCapabilities)) {
			forgetCompletedPull();
			throw new ServerOlderError();
		}
		_serverTakesPageBooks = serverTakesPageBooks(data.serverCapabilities);
		_serverTakesCollectionEntries = serverTakesCollectionEntries(data.serverCapabilities);
		_serverTakesPageMarks = takesPageMarks(data.serverCapabilities);
		_serverTakesConnectors = serverTakesConnectors(data.serverCapabilities);
		_serverTakesFolderWatch = serverTakesFolderWatch(data.serverCapabilities);
		_serverReadsAllOriginalFormats = serverReadsAllOriginalFormats(data.serverCapabilities);
		// Older servers send no serverTime; the offset then stays as it was.
		if (typeof data.serverTime === "number") {
			const sample = { serverTime: data.serverTime, sentAt, receivedAt };
			// Before the offset takes effect, so a save landing meanwhile is not moved twice.
			const ahead = await aheadOnFirstMeasurement(sample);
			if (ahead < 0 && (await markFirstMeasurement(ahead))) {
				await correctStampsMadeAhead(ahead);
				localBooks = await queries.getBooksForSync();
			}
			recordServerTime(sample);
		}
		// After the clock measurement, which must be stored first; a lost flag only hides Share until the next pull.
		await setServerSharesConnectors(serverSharesConnectors(data.serverCapabilities)).catch(
			() => {},
		);
		void queryClient.invalidateQueries({ queryKey: syncKeys.serverSharesConnectors });
		await setServerSharesHighlights(serverSharesHighlights(data.serverCapabilities)).catch(
			() => {},
		);
		void queryClient.invalidateQueries({ queryKey: syncKeys.serverSharesHighlights });
		await setServerMovesPlaces(serverMovesPlaces(data.serverCapabilities)).catch(() => {});
		await setServerYieldsTextOriginals(serverYieldsTextOriginals(data.serverCapabilities)).catch(
			() => {},
		);
		void queryClient.invalidateQueries({ queryKey: syncKeys.serverMovesPlaces });
		await setServerSendsPictureDelta(serverSendsPictureDelta(data.serverCapabilities)).catch(
			() => {},
		);

		// The server tells us outright which books it stores content for. Older
		// servers omit the field; fall back to inferring it per book below.
		const authoritativeContentIds = data.contentBookIds;

		const { changed, inferredContentIds, liveBookIds, mergedLists } = await applySnapshot(
			data,
			localBooks,
			{ source: "sync", isFirstPull: !hasAdoptedSettings },
		);
		// A toggle turned off during the merge must not be marked merged.
		const nowSettings = await queries.getSettings();
		await setMergedLists({
			highlights: mergedLists.highlights && nowSettings.syncHighlights,
			glossary: mergedLists.glossary && nowSettings.syncGlossary,
		});
		for (const id of inferredContentIds) serverHasContent.add(id);

		if (authoritativeContentIds) {
			for (const id of authoritativeContentIds) serverHasContent.add(id);
		}
		// Persist so a debounced push that runs before the next pull still knows what
		// the server holds. Without this every push re-uploads the whole library.
		await setServerContentIds(serverHasContent);
		await setServerPictures(serverPicturesAfterPull(listedPictures, data));
		await reconcileQuotaBlock(data.contentQuota, serverHasContent, liveBookIds);
		const wasWithheld = await getWithheldBooks();
		await setWithheldBooks(data.withheldBookCount, data.withheldBookIds);
		queryClient.invalidateQueries({ queryKey: syncKeys.all });
		if (_serverTakesPageMarks) {
			const nowWithheld = new Set(data.withheldBookIds ?? []);
			const isBookFreed =
				wasWithheld.ids.some((id) => !nowWithheld.has(id)) ||
				(data.withheldBookCount ?? 0) < wasWithheld.count;
			// Marks never fail the pull: they come again with the next one.
			await pullPageMarks(fetchPageMarksPage, isBookFreed).catch((err) =>
				log.warn("sync", "page marks pull failed:", err),
			);
		}

		// Invalidate React Query cache so UI reflects pulled changes
		if (changed) {
			invalidateMergedData();
			textIndex
				.reconcile()
				.catch((err) => log.warn("sync", "book text index reconcile failed:", err));
		}

		markPullCompleted();
		log("sync", "pull complete");
		if (await hasReadyLocalRevisions()) scheduleSyncPush(0);
	});

	return serverHasContent;
}

export type AccountTombstones = {
	bookIds: Set<string>;
	seriesIds: Set<string>;
	sessionIds: Set<string>;
	highlightIds: Set<string>;
	glossaryIds: Set<string>;
	/** Books the account holds, live: their text revision is the account's to keep. */
	liveBookIds: Set<string>;
};

/**
 * What the signed-in account has deleted, so a restore does not bring it back,
 * and the books it holds. Null when sync is off or the server cannot be reached.
 */
export async function fetchAccountTombstones(
	have: readonly { id: string; contentRev: number }[],
): Promise<AccountTombstones | null> {
	if (!(await isSyncReady())) return null;
	try {
		// Every capability, so no book and none of its highlights are withheld;
		// the revisions held keep the texts out unless the account is ahead.
		const res = await pullFetch(
			0,
			have.map((b) => b.id),
			formatHaveRevs(have),
			"",
			// Runs inside the sync lock: a hanging request must not stall sync and the restore.
			AbortSignal.timeout(15_000),
		);
		const data: SyncResponse = await res.json();
		if (!serverKeepsRevisions(data.serverCapabilities)) throw new ServerOlderError();
		const sessions = DeletedSessionIdsSchema.safeParse(data.deletedSessionIds ?? []);
		const deletedIds = <R extends { deleted?: boolean }>(
			rows: R[] | undefined,
			id: (r: R) => string,
		) => new Set((rows ?? []).filter((r) => r.deleted).map(id));
		return {
			bookIds: deletedIds(data.books, (b) => b.bookId),
			seriesIds: deletedIds(data.series, (s) => s.seriesId),
			sessionIds: new Set(sessions.success ? sessions.data : []),
			highlightIds: deletedIds(data.highlights, (h) => h.highlightId),
			glossaryIds: deletedIds(data.glossaryEntries, (g) => g.entryId),
			liveBookIds: new Set(data.books.filter((b) => !b.deleted).map((b) => b.bookId)),
		};
	} catch (err) {
		log.warn("sync", "account tombstones unavailable:", err);
		return null;
	}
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
 *
 * Sessions of `held` books were dropped by the server (it could not tell which
 * text they count words in) or left out of the push, so the watermark stays at
 * the oldest of them and every push offers them again until one places the book.
 */
export function nextSessionWatermark(
	rows: { bookId: string; updatedAt: number }[],
	current: number,
	nowMs: number = Date.now(),
	held: ReadonlySet<string> = new Set(),
): number {
	let max = current;
	let oldestHeld = Number.POSITIVE_INFINITY;
	for (const row of rows) {
		if (row.updatedAt > max) max = row.updatedAt;
		if (held.has(row.bookId)) oldestHeld = Math.min(oldestHeld, row.updatedAt);
	}
	return Math.max(current, Math.min(max, Math.max(current, nowMs), oldestHeld));
}

/**
 * @param serverHasContent bookIds the server already has content for, whose content
 * is omitted. Defaults to the persisted cache rather than an empty set:
 * an empty set means "the server has nothing", which re-uploads the entire library.
 */
export async function pushSync(serverHasContent?: Set<string>): Promise<void> {
	reportBooksNotBackedUp(await push(serverHasContent));
}

/**
 * Moves the stamps this device made before it knew its clock runs ahead of the
 * server's back by that much, so an edit made offline or before the first push
 * cannot outrank what other devices wrote since. A position that loses then
 * arrives in the reader as another device's, with the backward policy's Undo.
 */
async function correctStampsMadeAhead(offsetMs: number): Promise<void> {
	log(
		"sync",
		`clock ahead of the server by ${-offsetMs}ms on its first measurement, moving stamps back`,
	);
	const shifted = await queries.shiftBookStamps(offsetMs);
	await queries.shiftSettingsStamp(offsetMs);
	shiftPendingStamps(offsetMs);
	for (const { id, before, after } of shifted) {
		adoptCachedBookStamps(id, before, { bookId: id, ...after });
		if (after.updatedAt < before.updatedAt) {
			reportLoweredRevision(id, before.updatedAt, after.updatedAt);
		}
	}
	queryClient.invalidateQueries({ queryKey: settingsKeys.all });
}

const MAX_UNMEASURED_PUSH_WAITS = 3;
let _unmeasuredPushWaits = 0;

export function _resetUnmeasuredPushWaitsForTests(): void {
	_unmeasuredPushWaits = 0;
	heldPushRetryMs = HELD_PUSH_RETRY_MS;
	cancelScheduledPush();
}

// A held push is the only sign a change is waiting to go out; without a retry it
// waits for the user's next change or the next resume.
const HELD_PUSH_RETRY_MS = 30_000;
const MAX_HELD_PUSH_RETRY_MS = 10 * 60_000;
let heldPushRetryMs = HELD_PUSH_RETRY_MS;

function retryHeldPush(): void {
	scheduleSyncPush(heldPushRetryMs);
	heldPushRetryMs = Math.min(heldPushRetryMs * 2, MAX_HELD_PUSH_RETRY_MS);
}

export type ReviseOutcome =
	| { ok: true }
	| { ok: false; reason: RevisionRefusal | "refused" | "quota" | "not-synced" | "unknown" };

/**
 * Makes a new revision of a book: pushed first, taken in here only once the
 * server recorded it, so a refused one leaves nothing to roll back. A push that
 * cannot tell (held, failed after the server committed) reports "unknown"; the
 * next pull then brings the recorded revision in, or nothing changed. A book
 * the push cannot carry (too large to sync) is "not-synced".
 * Throws when the push fails.
 */
export async function pushRevision(revise: BookRevise): Promise<ReviseOutcome> {
	const pending: PendingRevise = { ...revise, outcome: { ok: false, reason: "unknown" } };
	reportBooksNotBackedUp(await push(undefined, pending));
	return pending.outcome;
}

type PendingRevise = BookRevise & { outcome: ReviseOutcome };

/** @returns books refused for lack of room that the user has not been told about yet. */
async function push(
	serverHasContent?: Set<string>,
	revise?: PendingRevise,
): Promise<NotBackedUpBook[]> {
	try {
		return await pushOnce(serverHasContent, revise);
	} catch (err) {
		recordSyncFailure(err);
		throw err;
	}
}

async function pushOnce(
	serverHasContent?: Set<string>,
	revise?: PendingRevise,
): Promise<NotBackedUpBook[]> {
	if (!(await isSyncReady())) return [];
	// A push before this sign-in's first pull would send positions the account has
	// moved past meanwhile, so it waits for one. A clock never compared with the
	// server's may run ahead: only a pull that measures it corrects the stamps, so
	// none go out before one has. A clock that cannot be measured (slow pulls, a
	// month off) still syncs after a few tries, with the server clamping its stamps.
	const isClockWaiting = async () =>
		_unmeasuredPushWaits < MAX_UNMEASURED_PUSH_WAITS && (await isClockUnmeasured());
	if (!hasCompletedPull() || (await isClockWaiting())) {
		try {
			await pullWithRetries();
		} catch (err) {
			log.warn("sync", "pull before push failed:", err);
		}
		if (!hasCompletedPull()) {
			log("sync", "push waits for a completed pull");
			reportEvent("push_waits_for_first_pull");
			retryHeldPush();
			return [];
		}
		if (await isClockWaiting()) {
			_unmeasuredPushWaits++;
			log("sync", "push waits for a pull that compares the clock with the server's");
			reportEvent("push_waits_for_clock_measurement");
			retryHeldPush();
			return [];
		}
	}
	heldPushRetryMs = HELD_PUSH_RETRY_MS;

	let notBackedUp: NotBackedUpBook[] = [];
	let reachedServer: PushedPlaces | null = null;
	await withSyncLock(async () => {
		log("sync", "pushing...");

		// Read inside the lock: a queued push must see what the one ahead of it just
		// committed, or it re-uploads the same content and resends the same sessions.
		const knownContentIds = serverHasContent ?? (await getServerContentIds());
		const sessionWatermark = await getSessionPushWatermark();
		// Until the account's settings have been pulled, the local row is install
		// defaults; pushing it would overwrite what the account holds.
		const hasAdoptedSettings = await hasAdoptedServerSettings();
		const mergedLists = await getMergedLists();
		// Loads the remembered place-moves flag, so a push before this run's first pull sends place revisions.
		await getServerMovesPlaces().catch(() => false);
		await fillMissingHighlightTexts(await queries.getAllHighlights()).catch((err) =>
			log.warn("sync", "highlight text fill failed:", err),
		);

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
			collectionEntryRows,
			connectorRows,
			customThemeRows,
			savedMixRows,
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
			queries.getAllCollectionEntriesForSync(),
			_serverTakesConnectors ? queries.getAllConnectorsForSync() : Promise.resolve([]),
			queries.getAllCustomThemesForSync(),
			queries.getAllSavedMixesForSync(),
		]);

		// Pristine pending chapter rows carry zero user data and are excluded from the
		// push payload — they will be recreated on any device via useChapterListSync.
		const pushable = books.filter(shouldPushBook);
		// Oversized books are local-only: their content/wordIndex exceed the bridge +
		// server limits, so they never leave the importing device. Their highlights and
		// glossary entries drop out automatically below (filtered by pushedBookIds);
		// reading sessions intentionally outlive the book, as for deletions.
		const ownRevisions = await localRevisions();
		const booksForPush = await withoutUnsettledRevisions(
			pushable.filter(isSyncEligible).filter(isPushablePageBook),
			ownRevisions,
		);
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
		const covers = await coversToPush(booksForPush, await getServerPictures());
		const booksWithContent = await Promise.all(
			booksForPush.map(async (book) => {
				const cover = covers.get(book.id);
				if (!needContent.has(book.id)) return bookToSync(book, undefined, cover);
				const contentData = await queries.getBookContent(book.id);
				if (contentData) uploadedContentIds.add(book.id);
				return bookToSync(book, contentData, cover);
			}),
		);

		const clippedSessions = clipSessionsForPush(readingSessionsRows);
		// Their words count a text the account may not hold under the book's number.
		const unsettledBookIds = new Set(
			[...ownRevisions.keys()].filter((bookId) => !pushedBookIds.has(bookId)),
		);
		const { pushable: sessionsForPush, rejected: rejectedSessions } = partitionPushableSessions(
			clippedSessions.filter((session) => !unsettledBookIds.has(session.bookId)).map(sessionToSync),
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

		const collectionsForPush = pushableCollections(
			{ collections: collectionRows, collectionBooks: collectionBookRows },
			{ withFolders: _serverTakesFolderWatch },
		);
		if (collectionsForPush.rejected > 0) {
			log("sync", `push: dropped ${collectionsForPush.rejected} malformed collection row(s)`);
		}

		const entriesForPush = _serverTakesCollectionEntries
			? pushableCollectionEntries(collectionEntryRows)
			: null;
		if (entriesForPush && entriesForPush.rejected > 0) {
			log("sync", `push: dropped ${entriesForPush.rejected} malformed collection entry row(s)`);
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
		const connectorsForPush = _serverTakesConnectors ? pushableConnectors(connectorRows) : null;
		if (connectorsForPush && connectorsForPush.rejected > 0) {
			log("sync", `push: dropped ${connectorsForPush.rejected} malformed connector row(s)`);
		}
		const wishlistForPush = pushableWishlist(wishlistRows);
		if (wishlistForPush.rejected > 0) {
			log("sync", `push: dropped ${wishlistForPush.rejected} malformed wishlist item(s)`);
		}

		const customThemesForPush = pushableCustomThemes(customThemeRows);
		if (customThemesForPush.rejected > 0) {
			log("sync", `push: dropped ${customThemesForPush.rejected} malformed custom theme(s)`);
		}

		const savedMixesForPush = pushableSavedMixes(savedMixRows);
		if (savedMixesForPush.rejected > 0) {
			log("sync", `push: dropped ${savedMixesForPush.rejected} malformed saved mix(es)`);
		}

		const payload: SyncPayload = {
			books: booksWithContent,
			settings: hasAdoptedSettings ? settingsToSync(settings) : null,
			// Omitted with the toggle off, or before a pull merged the account's: the list
			// is read as the full set, so what it lacks would be deleted.
			highlights:
				settings.syncHighlights && mergedLists.highlights
					? highlights
							.filter((highlight) => pushedBookIds.has(highlight.bookId))
							.map(highlightToSync)
					: undefined,
			glossaryEntries:
				settings.syncGlossary && mergedLists.glossary
					? glossaryEntries
							.filter((entry) => entry.bookId === null || pushedBookIds.has(entry.bookId))
							.map(entryToSync)
					: undefined,
			series: seriesRows.map(seriesToSync),
			readingSessions: settings.syncStats ? sessionsForPush : [],
			readingGoals: goalsForPush.pushable,
			collections: collectionsForPush.collections,
			collectionBooks: collectionsForPush.collectionBooks,
			collectionEntries: entriesForPush?.collectionEntries,
			smartShelves: shelvesForPush.shelves,
			bookmarks: bookmarksForPush.bookmarks,
			wishlist: wishlistForPush.wishlist,
			// Omitted with stats sync off, so the server keeps what it holds.
			speedTests: settings.syncStats ? speedTestsForPush.speedTests : undefined,
			customThemes: customThemesForPush.customThemes,
			savedMixes: savedMixesForPush.savedMixes,
			connectors: connectorsForPush?.connectors,
		};

		if (revise && ownRevisions.has(revise.bookId)) {
			// Its map would start from the text this device holds, not the one the account does.
			revise.outcome = { ok: false, reason: "unknown" };
			return;
		}
		if (revise && !revisePayload(payload, revise)) {
			revise.outcome = { ok: false, reason: "not-synced" };
			return;
		}
		const pushedOwnRevisions = await withLocalRevisions(
			payload,
			booksForPush,
			ownRevisions,
			uploadedContentIds,
		);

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
		const sent = withoutHeldPictures(payload, await getServerPictures());
		const body = JSON.stringify(sent);
		log(
			"sync",
			`push payload books=${booksWithContent.length} standalone=${standaloneCount} chapterRows=${chapterRowCount} contentUploads=${uploadedContentIds.size} highlights=${payload.highlights?.length ?? "off"} glossaryEntries=${payload.glossaryEntries?.length ?? "off"} series=${payload.series?.length ?? 0} readingSessions=${payload.readingSessions?.length ?? 0} readingGoals=${goalsForPush.pushable.length} collections=${collectionsForPush.collections.length} collectionBooks=${collectionsForPush.collectionBooks.length} bookmarks=${bookmarksForPush.bookmarks.length} wishlist=${wishlistForPush.wishlist.length} bodyBytes=${body.length} topSeries=[${topSeries.join(",")}]`,
		);

		const { quotaRejection, stamps } = await postPush(body);
		// Before the stamps: they count in the revision this push introduced.
		if (revise) {
			revise.outcome = await takeInPushedRevision(revise, stamps, quotaRejection);
		}
		for (const [bookId, own] of pushedOwnRevisions) {
			await settlePushedLocalRevision(bookId, own, stamps, quotaRejection);
		}
		// The server has committed: a failed adopt must not skip the bookkeeping below.
		if (stamps) {
			await adoptPushStamps(payload, stamps).catch((err) =>
				log.error("sync", "push: could not adopt the server's stamps", err),
			);
		}
		const refusedGlossaryImageIds = stamps?.refusedGlossaryImageIds ?? [];
		if (refusedGlossaryImageIds.length > 0) {
			log.warn(
				"sync",
				`push: glossary pictures over the quota [${refusedGlossaryImageIds.join(",")}]`,
			);
		}
		await setServerPictures(
			serverPicturesAfterPush(await getServerPictures(), sent, {
				bookIds: quotaRejection?.rejectedContentBookIds ?? [],
				glossaryEntryIds: refusedGlossaryImageIds,
			}),
		).catch((err) => log.error("sync", "push: could not record the pushed pictures", err));
		await reportRefusedCollectionCovers(
			stamps?.refusedCollectionCoverIds ?? [],
			collectionRows,
		).catch((err) => log.error("sync", "push: could not report refused collection pictures", err));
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
		const stale = stamps?.stalePositionBookIds ?? [];
		if (stale.length > 0) {
			// The server kept a newer position; only a pull brings it through the
			// revision-safe merge and the reader's own decision.
			log("sync", `push: server holds newer positions of [${stale.join(",")}]`);
			schedulePull("for positions newer on the server", 0);
		}
		const rejectedPositions = stamps?.rejectedPositionBookIds ?? [];
		if (rejectedPositions.length > 0) {
			log.error(
				"sync",
				`push: server rejected positions past the text of [${rejectedPositions.join(",")}]`,
			);
			reportEvent("position_rejected_by_server", { extra: { books: rejectedPositions.length } });
		}
		const unplaced = new Set(stamps?.unplacedAnchorBookIds ?? []);
		if (unplaced.size > 0) {
			log("sync", `push: server could not place anchors of [${[...unplaced].join(",")}]`);
		}
		if (settings.syncStats && clippedSessions.length > 0) {
			await Preferences.set({
				key: SESSIONS_PUSHED_KEY,
				value: String(
					nextSessionWatermark(
						clippedSessions,
						sessionWatermark,
						Date.now(),
						new Set([...unplaced, ...unsettledBookIds]),
					),
				),
			});
		}

		if (_serverTakesPageMarks) {
			await pushPageMarks(postPageMarks, pushedBookIds).catch((err) =>
				log.warn("sync", "page marks push failed:", err),
			);
		}

		await recordSyncSuccess();

		queryClient.invalidateQueries({ queryKey: syncKeys.cloudStorage });
		log("sync", "push complete");
		// Only a place the server says it kept: another device's newer move wins there.
		const placed = new Set(stamps?.placedBookIds ?? []);
		reachedServer = new Map(
			booksWithContent
				.filter((b) => b.placeUpdatedAt != null && placed.has(b.bookId))
				.map((b) => [b.bookId, b.sourceConnectorId ?? null]),
		);
	});
	scheduleBlobUpload(blobBackend());
	if (reachedServer) freeMovedBooksOldCopies(reachedServer);
	return notBackedUp;
}

/**
 * Leaves out each book with a signed-out revision a pull has not confirmed:
 * its anchors count a text the account may not hold under that number. A
 * confirmed one this push cannot carry goes the way of a refused one.
 */
async function withoutUnsettledRevisions(
	books: Book[],
	ownRevisions: ReadonlyMap<string, LocalRevision>,
): Promise<Book[]> {
	if (ownRevisions.size === 0) return books;
	const carried = new Map(books.map((b) => [b.id, b]));
	for (const [bookId, own] of ownRevisions) {
		const book = carried.get(bookId);
		if (isLocalRevisionReady(bookId) && book?.contentHash === own.toHash) continue;
		if (isLocalRevisionReady(bookId)) {
			await markLocalRevisionRefused(bookId);
			schedulePull("for the text of a signed-out revision this device cannot push", 0);
		}
		carried.delete(bookId);
	}
	return [...carried.values()];
}

/**
 * Each signed-out revision a pull confirmed goes up as the book's next
 * revision, with the text and the anchors the device holds: they already
 * count its words, so none is shifted.
 */
async function withLocalRevisions(
	payload: SyncPayload,
	booksForPush: readonly Book[],
	ownRevisions: ReadonlyMap<string, LocalRevision>,
	uploadedContentIds: Set<string>,
): Promise<Map<string, LocalRevision>> {
	const pushed = new Map<string, LocalRevision>();
	for (const [bookId, own] of ownRevisions) {
		if (!isLocalRevisionReady(bookId)) continue;
		const index = payload.books.findIndex((b) => b.bookId === bookId && !b.deleted);
		const book = booksForPush.find((b) => b.id === bookId);
		const content = index >= 0 && book ? await queries.getBookContent(bookId) : null;
		if (!book || !content) {
			dropBookFromPayload(payload, bookId);
			await markLocalRevisionRefused(bookId);
			continue;
		}
		payload.books[index] = {
			...bookToSync(book, content, payload.books[index]?.customCover),
			contentRev: own.fromRev + 1,
			revisionMap: { fromRev: own.fromRev, runs: own.runs },
		};
		uploadedContentIds.add(bookId);
		pushed.set(bookId, own);
	}
	return pushed;
}

function dropBookFromPayload(payload: SyncPayload, bookId: string): void {
	payload.books = payload.books.filter((b) => b.bookId !== bookId);
	payload.highlights = payload.highlights?.filter((h) => h.bookId !== bookId);
	payload.glossaryEntries = payload.glossaryEntries?.filter((e) => e.bookId !== bookId);
	if (payload.bookmarks) payload.bookmarks = payload.bookmarks.filter((b) => b.bookId !== bookId);
}

async function settlePushedLocalRevision(
	bookId: string,
	own: LocalRevision,
	stamps: SyncPushStamps | null,
	quotaRejection: ContentQuotaExceeded | null,
): Promise<void> {
	if (quotaRejection?.rejectedContentBookIds.includes(bookId)) return;
	const refusal = stamps?.refusedRevisions?.find((r) => r.bookId === bookId);
	// Too many shared texts to check in one push: the next push asks again.
	if (refusal?.reason === "check-later") return;
	if (refusal) {
		// The account's text wins; the next pull, still naming this text, gets the account's and aligns to it.
		await markLocalRevisionRefused(bookId);
		schedulePull("for the text of a refused signed-out revision", 0);
		return;
	}
	const admitted = stamps?.admittedRevisions?.some(
		(r) => r.bookId === bookId && r.contentRev === own.fromRev + 1,
	);
	if (admitted && (await takeInPushedLocalRevision(bookId, own.fromRev))) invalidateMergedData();
}

async function takeInPushedRevision(
	revise: BookRevise,
	stamps: SyncPushStamps | null,
	quotaRejection: ContentQuotaExceeded | null,
): Promise<ReviseOutcome> {
	if (quotaRejection?.rejectedContentBookIds.includes(revise.bookId)) {
		return { ok: false, reason: "quota" };
	}
	const refusal = stamps?.refusedRevisions?.find((r) => r.bookId === revise.bookId);
	if (refusal) {
		return { ok: false, reason: isRevisionRefusal(refusal.reason) ? refusal.reason : "refused" };
	}
	const toRev = revise.fromRev + 1;
	const admitted = stamps?.admittedRevisions?.some(
		(r) => r.bookId === revise.bookId && r.contentRev === toRev,
	);
	if (!admitted) return { ok: false, reason: "unknown" };
	try {
		if (!(await takeInRevision(revise, toRev))) return { ok: false, reason: "unknown" };
	} catch (err) {
		log.error("sync", `push: taking in revision ${toRev} of ${revise.bookId} failed:`, err);
		return { ok: false, reason: "unknown" };
	}
	invalidateMergedData();
	return { ok: true };
}

// ---------------------------------------------------------------------------
// Full sync (pull then push)
// ---------------------------------------------------------------------------

/**
 * @param reportNotBackedUp false when the caller tells the user about every
 * blocked book itself, as a manual sync does.
 */
export async function fullSync({ reportNotBackedUp = true } = {}): Promise<void> {
	const serverHasContent = await pullWithRetries();
	const notBackedUp = await push(serverHasContent);
	if (reportNotBackedUp) reportBooksNotBackedUp(notBackedUp);
}

let pullRetryDelaysMs: readonly number[] = [1000, 4000];
let pullInFlight: Promise<Set<string>> | null = null;

export function _setPullRetryDelaysForTests(delays: readonly number[]): void {
	pullRetryDelaysMs = delays;
}

/** Concurrent callers share one run; rejects with the last attempt's error. */
export function pullWithRetries(): Promise<Set<string>> {
	pullInFlight ??= (async () => {
		for (let attempt = 0; ; attempt++) {
			try {
				return await pullSync();
			} catch (err) {
				const delay = pullRetryDelaysMs[attempt];
				if (delay === undefined || err instanceof ServerOlderError) {
					recordSyncFailure(err);
					throw err;
				}
				log.warn("sync", `pull failed, retrying in ${delay}ms:`, err);
				await new Promise((resolve) => setTimeout(resolve, delay));
			}
		}
	})().finally(() => {
		pullInFlight = null;
	});
	return pullInFlight;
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

function cancelScheduledPush(): void {
	if (!_pushTimer) return;
	clearTimeout(_pushTimer);
	_pushTimer = null;
}

const HELD_BOOK_PULL_DELAY_MS = 1500;
let _pullTimer: ReturnType<typeof setTimeout> | null = null;

function schedulePull(reason: string, delayMs: number): void {
	if (!SYNC_ENABLED) return;
	if (_pullTimer) clearTimeout(_pullTimer);
	_pullTimer = setTimeout(() => {
		_pullTimer = null;
		pullSync().catch((err) => {
			recordSyncFailure(err);
			log.error("sync", `pull ${reason} failed:`, err);
		});
	}, delayMs);
}

// Debounced: a route transition releases and re-takes the reader's hold within a frame.
pullWhenHeldBookFreed(() => schedulePull("after a held book was freed", HELD_BOOK_PULL_DELAY_MS));
