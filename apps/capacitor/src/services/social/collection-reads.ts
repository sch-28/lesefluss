import type { CollectionRead, CollectionReadBody, CollectionReadStartBody } from "@lesefluss/core";
import { collectionReadErrorMessage, SOCIAL_API } from "@lesefluss/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { noAnswerMessage } from "../../utils/network-error";
import { authedFetch } from "../authed-fetch";
import { socialKeys } from "../db/hooks/query-keys";
import { buddyReadsClient } from "./buddy-reads";
import { socialQueryDefaults } from "./cache";
import { shareErrorReason } from "./shares";

async function postJson<T>(path: string, body: unknown): Promise<T> {
	const res = await authedFetch(path, { method: "POST", body: JSON.stringify(body) });
	return res.json();
}

export const collectionReadsClient = {
	get: async (shareId: string) => {
		const res = await authedFetch(`${SOCIAL_API.collectionRead}?id=${encodeURIComponent(shareId)}`);
		return res.json() as Promise<CollectionRead>;
	},
	set: (body: CollectionReadBody) => postJson<{ ok: true }>(SOCIAL_API.collectionRead, body),
	start: (body: CollectionReadStartBody) =>
		postJson<{ buddyReadId: string; inviteId: string | null }>(
			SOCIAL_API.collectionReadStart,
			body,
		),
};

export function collectionReadFailureMessage(err: unknown): string {
	if (err instanceof TypeError) return noAnswerMessage();
	return collectionReadErrorMessage(shareErrorReason(err));
}

export function useCollectionRead(shareId: string | null) {
	return useQuery({
		queryKey: socialKeys.collectionRead(shareId ?? ""),
		queryFn: () => collectionReadsClient.get(shareId as string),
		enabled: !!shareId,
		...socialQueryDefaults,
	});
}

function useInvalidateCollectionRead() {
	const client = useQueryClient();
	return () => {
		void client.invalidateQueries({ queryKey: socialKeys.collectionShares });
		void client.invalidateQueries({ queryKey: socialKeys.collectionReadAll });
		void client.invalidateQueries({ queryKey: socialKeys.buddyReads });
		void client.invalidateQueries({ queryKey: socialKeys.inbox });
	};
}

export function useSetCollectionRead() {
	const invalidate = useInvalidateCollectionRead();
	return useMutation({ mutationFn: collectionReadsClient.set, onSettled: invalidate });
}

/** The buddy read the viewer is in now, and the book they read it in when the server named it. */
export type CollectionReadPlaceJoined = { buddyReadId: string; bookId: string | null };

async function acceptPlace(inviteId: string): Promise<CollectionReadPlaceJoined> {
	const joined = await buddyReadsClient.respond({ inviteId, action: "accept" });
	return { buddyReadId: joined.buddyReadId, bookId: joined.bookId };
}

/**
 * Starts the buddy read of one place of the list, or joins the one the friend
 * started there (the server asks the viewer again when their invite lapsed).
 */
export async function startCollectionReadPlace(
	body: CollectionReadStartBody,
): Promise<CollectionReadPlaceJoined> {
	const started = await collectionReadsClient.start(body);
	if (!started.inviteId) return { buddyReadId: started.buddyReadId, bookId: null };
	return acceptPlace(started.inviteId);
}

export function useStartCollectionReadPlace() {
	const invalidate = useInvalidateCollectionRead();
	return useMutation({ mutationFn: startCollectionReadPlace, onSettled: invalidate });
}

export function useJoinCollectionReadPlace() {
	const invalidate = useInvalidateCollectionRead();
	return useMutation({ mutationFn: acceptPlace, onSettled: invalidate });
}
