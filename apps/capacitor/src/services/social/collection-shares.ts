import { Preferences } from "@capacitor/preferences";
import type {
	CollectionShareBody,
	CollectionShareRespondBody,
	CollectionShareSnapshot,
	CollectionShares,
	ReceivedCollectionShare,
} from "@lesefluss/core";
import {
	COLLECTION_ENTRY_TITLE_MAX,
	collectionShareErrorMessage,
	SOCIAL_API,
} from "@lesefluss/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { useSyncContext } from "../../contexts/sync-context-value";
import { log } from "../../utils/log";
import { noAnswerMessage } from "../../utils/network-error";
import { randomHexId } from "../../utils/random-id";
import { AuthedFetchError, authedFetch } from "../authed-fetch";
import { collectionKeys, socialKeys } from "../db/hooks/query-keys";
import { applyEntryLinks, type EntryLink } from "../db/queries/collection-entries";
import { deleteCollection } from "../db/queries/collections";
import {
	getBookFileHashes,
	getDeletedCollectionIds,
	getLiveCollectionIds,
	getSharedCopyGaps,
	writeSharedCollectionCopy,
} from "../db/queries/shared-collection-copy";
import { queryClient } from "../query-client";
import { scheduleSyncPush } from "../sync";
import { getToken, IS_WEB_BUILD } from "../sync/session";
import { socialQueryDefaults } from "./cache";
import { resolveSharedPlaces } from "./collection-share-copy";
import { shareErrorReason } from "./shares";

async function postJson<T>(path: string, body: unknown): Promise<T> {
	const res = await authedFetch(path, { method: "POST", body: JSON.stringify(body) });
	return res.json();
}

export const collectionSharesClient = {
	list: async () => {
		const res = await authedFetch(SOCIAL_API.collectionShares);
		return res.json() as Promise<CollectionShares>;
	},
	read: async (shareId: string) => {
		const res = await authedFetch(
			`${SOCIAL_API.collectionShare}?id=${encodeURIComponent(shareId)}`,
		);
		return res.json() as Promise<CollectionShareSnapshot>;
	},
	share: (body: CollectionShareBody) =>
		postJson<{ shareId: string; version: number }>(SOCIAL_API.collectionShare, body),
	respond: (body: CollectionShareRespondBody) =>
		postJson<{ ok: true }>(SOCIAL_API.collectionShareRespond, body),
	revoke: (shareId: string) =>
		postJson<{ ok: true }>(SOCIAL_API.collectionShareRevoke, { shareId }),
};

export function collectionShareFailureMessage(err: unknown): string {
	if (err instanceof TypeError) return noAnswerMessage();
	if (err instanceof Error && err.message === "COLLECTION_ENTRIES_FULL") {
		return "Your library holds too many entries without a book to add this list.";
	}
	return collectionShareErrorMessage(shareErrorReason(err));
}

/**
 * New copies kept after an accept whose answer never arrived, by share, so a
 * retry writes into the same collection, after a restart too: the server learns
 * the copy's id only from the accept. A copy from before a stop is not kept
 * here: the retry finds it again among the share's former copies.
 */
const UNCONFIRMED_COPIES_KEY = "collection_share_unconfirmed_copies";

async function loadUnconfirmedCopies(): Promise<Record<string, string>> {
	const { value } = await Preferences.get({ key: UNCONFIRMED_COPIES_KEY });
	try {
		const parsed = JSON.parse(value ?? "{}") as unknown;
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
		return Object.fromEntries(
			Object.entries(parsed).filter((e): e is [string, string] => typeof e[1] === "string"),
		);
	} catch {
		return {};
	}
}

async function setUnconfirmedCopy(shareId: string, copyCollectionId: string | null): Promise<void> {
	const copies = await loadUnconfirmedCopies();
	if (copyCollectionId) copies[shareId] = copyCollectionId;
	else delete copies[shareId];
	await Preferences.set({ key: UNCONFIRMED_COPIES_KEY, value: JSON.stringify(copies) });
}

export async function clearUnconfirmedCopies(): Promise<void> {
	await Preferences.remove({ key: UNCONFIRMED_COPIES_KEY });
}

/**
 * Adds a shared list to the library as the reader's own ordered collection. The
 * copy is written first and taken back if the server refuses, so an accepted
 * share always has its collection. A lost answer or a server error keeps the
 * copy: the server may have accepted. A list shared again after a stop writes
 * into the reader's copy from before, while it is still in the library.
 */
export async function acceptCollectionShare(shareId: string): Promise<string> {
	const snapshot = await collectionSharesClient.read(shareId);
	const places = await resolveSharedPlaces(snapshot, await getBookFileHashes());
	const unconfirmed = (await loadUnconfirmedCopies())[shareId];
	const formerIds = snapshot.formerCopyIds ?? [];
	const live = new Set(await getLiveCollectionIds(formerIds));
	const former = [...formerIds].reverse().find((id) => live.has(id));
	let copyCollectionId = unconfirmed ?? former ?? randomHexId();
	const isFresh = !unconfirmed && !former;
	try {
		await writeSharedCollectionCopy(copyCollectionId, snapshot.name, places);
	} catch (err) {
		// The reader deleted the kept copy in between: start a new one.
		if (isFresh) throw err;
		if (unconfirmed) await setUnconfirmedCopy(shareId, null);
		copyCollectionId = randomHexId();
		await writeSharedCollectionCopy(copyCollectionId, snapshot.name, places);
	}
	try {
		await collectionSharesClient.respond({
			shareId,
			action: "accept",
			version: snapshot.version,
			copyCollectionId,
		});
	} catch (err) {
		if (err instanceof AuthedFetchError && err.status < 500) {
			await setUnconfirmedCopy(shareId, null);
			// A copy from before the stop is the reader's own list and stays.
			if (copyCollectionId !== former) await deleteCollection(copyCollectionId);
		} else if (copyCollectionId !== former) {
			await setUnconfirmedCopy(shareId, copyCollectionId);
		}
		throw err;
	}
	await setUnconfirmedCopy(shareId, null);
	return copyCollectionId;
}

/** Replaces the copy's places with the sender's newer list, matched against the library as it is now. */
export async function applyCollectionShareUpdate(
	shareId: string,
	copyCollectionId: string,
): Promise<void> {
	const snapshot = await collectionSharesClient.read(shareId);
	const places = await resolveSharedPlaces(snapshot, await getBookFileHashes());
	await writeSharedCollectionCopy(copyCollectionId, snapshot.name, places);
	await collectionSharesClient.respond({ shareId, action: "apply", version: snapshot.version });
}

/**
 * How long a read of a list with gaps stands, while neither the list nor the
 * library's hashes changed: the sender keys a place on the server without a
 * new list version.
 */
const LINK_READ_STANDS_MS = 30 * 60_000;

const lastLinkReads = new Map<string, { updatedAt: number; ownHashes: string; at: number }>();

export function _resetLinkReadsForTests(): void {
	lastLinkReads.clear();
}

/**
 * Links the missing places of the reader's shared copies to books the library
 * has gained since: the server holds the list's keyed digests, so each copy's
 * list is read again. A place is the entry at the list's position with the
 * list's title there, so a copy behind the sender's newer list links nothing
 * that moved. The number of places linked.
 */
export async function linkSharedCopies(): Promise<number> {
	if (typeof navigator !== "undefined" && navigator.onLine === false) return 0;
	if (!IS_WEB_BUILD && !(await getToken())) return 0;
	const { received } = await collectionSharesClient.list();
	const ownBooks = await getBookFileHashes();
	if (ownBooks.length === 0) return 0;
	const ownHashes = ownBooks
		.map((b) => b.sourceSha256)
		.sort()
		.join();
	const links: EntryLink[] = [];
	for (const share of received) {
		// A share whose sender is hidden is closed: its read always refuses.
		if (share.state !== "accepted" || !share.sender) continue;
		const gaps = await getSharedCopyGaps(share.copyCollectionId);
		if (gaps.entries.length === 0) continue;
		const last = lastLinkReads.get(share.shareId);
		if (
			last &&
			last.updatedAt === share.updatedAt &&
			last.ownHashes === ownHashes &&
			Date.now() - last.at < LINK_READ_STANDS_MS
		)
			continue;
		const snapshot = await collectionSharesClient.read(share.shareId).catch(() => null);
		if (!snapshot) continue;
		lastLinkReads.set(share.shareId, { updatedAt: share.updatedAt, ownHashes, at: Date.now() });
		const places = await resolveSharedPlaces(snapshot, ownBooks);
		const taken = new Set(gaps.memberIds);
		for (const entry of gaps.entries) {
			const place = entry.position === null ? undefined : places[entry.position];
			if (
				!place?.bookId ||
				taken.has(place.bookId) ||
				place.title.trim().slice(0, COLLECTION_ENTRY_TITLE_MAX) !== entry.title
			)
				continue;
			taken.add(place.bookId);
			links.push({
				entryId: entry.id,
				collectionId: share.copyCollectionId,
				bookId: place.bookId,
				join: true,
				seriesIndex: entry.seriesIndex,
				position: entry.position,
			});
		}
	}
	if (links.length === 0) return 0;
	await applyEntryLinks(links);
	await queryClient.invalidateQueries({ queryKey: collectionKeys.all });
	scheduleSyncPush();
	return links.length;
}

let linkTimer: ReturnType<typeof setTimeout> | null = null;

/** One run after a batch of imports: each run reads the list of every copy with a gap, and reads are rate limited. */
export function scheduleSharedCopyLinks(delayMs = 5_000): void {
	if (linkTimer) clearTimeout(linkTimer);
	linkTimer = setTimeout(() => {
		linkTimer = null;
		linkSharedCopies().catch((err) => log.warn("social", "shared copy link failed:", err));
	}, delayMs);
}

/**
 * An unconfirmed copy is done with once the server lists the accept, and goes
 * with a takedown, also one that came before the accept landed. A share the
 * server no longer offers otherwise (withdrawn before the accept landed) leaves
 * the copy as the reader's own list.
 */
async function settleUnconfirmedCopies(shares: CollectionShares): Promise<void> {
	const copies = Object.entries(await loadUnconfirmedCopies());
	const removedBeforeAccept = new Set(shares.removedBeforeAccept ?? []);
	for (const [shareId, copyCollectionId] of copies) {
		const listed = shares.received.find((r) => r.shareId === shareId);
		const isRemoved = listed?.state === "removed" || removedBeforeAccept.has(shareId);
		if (isRemoved) await deleteCollection(copyCollectionId);
		if (listed || isRemoved) {
			await setUnconfirmedCopy(shareId, null);
			continue;
		}
		try {
			await collectionSharesClient.read(shareId);
		} catch (err) {
			if (err instanceof AuthedFetchError && err.status < 500 && err.status !== 429)
				await setUnconfirmedCopy(shareId, null);
		}
	}
}

/**
 * The reader's shares. A copy the reader deleted, here or on another device,
 * leaves its share on the way, so the sender's updates stop coming.
 */
export async function listCollectionShares(): Promise<CollectionShares> {
	const shares = await collectionSharesClient.list();
	await settleUnconfirmedCopies(shares);
	const held = shares.received.filter((r) => r.state === "accepted");
	const deleted = new Set(await getDeletedCollectionIds(held.map((r) => r.copyCollectionId)));
	const left = held.filter((r) => deleted.has(r.copyCollectionId));
	if (left.length === 0) return shares;
	await Promise.allSettled(
		left.map((r) => collectionSharesClient.respond({ shareId: r.shareId, action: "leave" })),
	);
	return { ...shares, received: shares.received.filter((r) => !left.includes(r)) };
}

export function useCollectionShares(enabled = true) {
	return useQuery({
		queryKey: socialKeys.collectionShares,
		queryFn: listCollectionShares,
		enabled,
		...socialQueryDefaults,
	});
}

/** One read per visit at most: each counts against the server's hourly read limit. */
const SNAPSHOT_STALE_MS = 10 * 60_000;

/** The sender's list behind a held copy, read only while `enabled`. */
export function useHeldShareSnapshot(
	share: Pick<ReceivedCollectionShare, "shareId" | "updatedAt"> | null,
	enabled: boolean,
) {
	return useQuery({
		queryKey: socialKeys.collectionShareSnapshot(share?.shareId ?? "", share?.updatedAt ?? 0),
		queryFn: () => collectionSharesClient.read(share?.shareId ?? ""),
		enabled: enabled && !!share,
		...socialQueryDefaults,
		staleTime: SNAPSHOT_STALE_MS,
		refetchOnWindowFocus: false,
		refetchOnMount: true,
	});
}

/** "from Anna" by each copy of a friend's list the reader holds, so it tells apart from an own collection of that name. */
export function sharedCopyOwners(
	shares: CollectionShares | undefined,
): ReadonlyMap<string, string> {
	return new Map(
		(shares?.received ?? [])
			.filter((r) => r.state === "accepted")
			.map((r) => [r.copyCollectionId, `from ${r.sender?.name ?? "a friend"}`]),
	);
}

export function useSharedCopyOwners(): ReadonlyMap<string, string> {
	const { isLoggedIn } = useSyncContext();
	// The lists are always on screen: a visit refetches only once the shares went stale.
	const { data } = useQuery({
		queryKey: socialKeys.collectionShares,
		queryFn: listCollectionShares,
		enabled: isLoggedIn,
		...socialQueryDefaults,
		refetchOnMount: true,
	});
	return useMemo(() => sharedCopyOwners(data), [data]);
}

function useCollectionShareMutation<T, R>(
	mutationFn: (vars: T) => Promise<R>,
	isLocalWrite: boolean,
) {
	const client = useQueryClient();
	return useMutation({
		mutationFn,
		onSettled: () => {
			void client.invalidateQueries({ queryKey: socialKeys.collectionShares });
			void client.invalidateQueries({ queryKey: socialKeys.inbox });
			if (!isLocalWrite) return;
			scheduleSyncPush();
			return client.invalidateQueries({ queryKey: collectionKeys.all });
		},
	});
}

export function useShareCollection() {
	return useCollectionShareMutation(collectionSharesClient.share, false);
}

export function useRevokeCollectionShare() {
	return useCollectionShareMutation(collectionSharesClient.revoke, false);
}

export function useDeclineCollectionShare() {
	return useCollectionShareMutation(
		(shareId: string) => collectionSharesClient.respond({ shareId, action: "decline" }),
		false,
	);
}

export function useAcceptCollectionShare() {
	return useCollectionShareMutation(acceptCollectionShare, true);
}

export function useApplyCollectionShareUpdate() {
	return useCollectionShareMutation(
		(vars: { shareId: string; copyCollectionId: string }) =>
			applyCollectionShareUpdate(vars.shareId, vars.copyCollectionId),
		true,
	);
}
