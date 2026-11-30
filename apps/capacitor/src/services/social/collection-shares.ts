import type {
	CollectionShareBody,
	CollectionShareRespondBody,
	CollectionShareSnapshot,
	CollectionShares,
} from "@lesefluss/core";
import { collectionShareErrorMessage, SOCIAL_API } from "@lesefluss/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { randomHexId } from "../../utils/random-id";
import { AuthedFetchError, authedFetch } from "../authed-fetch";
import { collectionKeys, socialKeys } from "../db/hooks/query-keys";
import { deleteCollection } from "../db/queries/collections";
import {
	getBookFileHashes,
	getDeletedCollectionIds,
	writeSharedCollectionCopy,
} from "../db/queries/shared-collection-copy";
import { scheduleSyncPush } from "../sync";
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
	if (err instanceof TypeError) return "You're offline. Check your connection and try again.";
	if (err instanceof Error && err.message === "COLLECTION_ENTRIES_FULL") {
		return "Your library holds too many entries without a book to add this list.";
	}
	return collectionShareErrorMessage(shareErrorReason(err));
}

/** Copies kept after an accept whose answer never arrived, so a retry writes into the same collection. */
const unconfirmedCopies = new Map<string, string>();

/**
 * Adds a shared list to the library as the reader's own ordered collection. The
 * copy is written first and taken back if the server refuses, so an accepted
 * share always has its collection. A lost answer or a server error keeps the
 * copy: the server may have accepted.
 */
export async function acceptCollectionShare(shareId: string): Promise<string> {
	const snapshot = await collectionSharesClient.read(shareId);
	const places = await resolveSharedPlaces(snapshot, await getBookFileHashes());
	let copyCollectionId = unconfirmedCopies.get(shareId) ?? randomHexId();
	try {
		await writeSharedCollectionCopy(copyCollectionId, snapshot.name, places);
	} catch (err) {
		// The reader deleted the kept copy in between: start a new one.
		if (!unconfirmedCopies.delete(shareId)) throw err;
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
			unconfirmedCopies.delete(shareId);
			await deleteCollection(copyCollectionId);
		} else {
			unconfirmedCopies.set(shareId, copyCollectionId);
		}
		throw err;
	}
	unconfirmedCopies.delete(shareId);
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
 * The reader's shares. A copy the reader deleted, here or on another device,
 * leaves its share on the way, so the sender's updates stop coming.
 */
export async function listCollectionShares(): Promise<CollectionShares> {
	const shares = await collectionSharesClient.list();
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
