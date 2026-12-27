import type {
	AddFriendByHandleResult,
	InviteInfo,
	InvitePreview,
	RelationshipState,
	RespondToRequestBody,
	SignedOutInvitePreview,
	SocialRelationships,
} from "@lesefluss/core";
import { SOCIAL_API, socialActionErrorMessage } from "@lesefluss/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "../../components/toast";
import { noAnswerMessage, UNREACHABLE_MESSAGE } from "../../utils/network-error";
import { AuthedFetchError, authedFetch } from "../authed-fetch";
import { socialKeys } from "../db/hooks/query-keys";
import { offerPushAfterFriendship } from "../push/offer";
import { SYNC_URL } from "../sync/auth-client";
import { SYNC_ENABLED } from "../sync/session";
import { socialQueryDefaults } from "./cache";
import { socialErrorBody } from "./profile";

async function getJson<T>(path: string): Promise<T> {
	const res = await authedFetch(path);
	return res.json();
}

async function postJson<T>(path: string, body: unknown = {}): Promise<T> {
	const res = await authedFetch(path, { method: "POST", body: JSON.stringify(body) });
	return res.json();
}

export const friendsClient = {
	relationships: () => getJson<SocialRelationships>(SOCIAL_API.relationships),
	addByHandle: (handle: string) =>
		postJson<AddFriendByHandleResult>(SOCIAL_API.friendRequestByHandle, { handle }),
	respond: (body: RespondToRequestBody) =>
		postJson<{ state: RelationshipState }>(SOCIAL_API.friendRequestRespond, body),
	cancel: (requestId: string) =>
		postJson<{ state: RelationshipState }>(SOCIAL_API.friendRequestCancel, { requestId }),
	remove: (userId: string) =>
		postJson<{ state: RelationshipState }>(SOCIAL_API.friendRemove, { userId }),
	block: (userId: string) => postJson<{ ok: true }>(SOCIAL_API.block, { userId }),
	unblock: (userId: string) => postJson<{ ok: true }>(SOCIAL_API.unblock, { userId }),
	currentInvite: () => getJson<InviteInfo | null>(SOCIAL_API.invite),
	createInvite: () => postJson<InviteInfo>(SOCIAL_API.invite),
	revokeInvite: () => postJson<{ ok: true }>(SOCIAL_API.inviteRevoke),
	previewInvite: (token: string) => postJson<InvitePreview>(SOCIAL_API.invitePreview, { token }),
	redeemInvite: (token: string) => postJson<InvitePreview>(SOCIAL_API.inviteRedeem, { token }),
};

export function socialErrorMessage(err: unknown): string {
	if (err instanceof AuthedFetchError) {
		return socialActionErrorMessage(
			err.status === 429 ? "rate_limited" : socialErrorBody(err).reason,
		);
	}
	if (err instanceof TypeError) return noAnswerMessage();
	return socialActionErrorMessage(undefined);
}

export function useRelationships(enabled = true) {
	return useQuery({
		queryKey: socialKeys.relationships,
		queryFn: friendsClient.relationships,
		enabled,
		...socialQueryDefaults,
	});
}

function useRelationshipMutation<TVariables, TResult = unknown>(
	run: (variables: TVariables) => Promise<TResult>,
) {
	const client = useQueryClient();
	return useMutation({
		mutationFn: run,
		onSuccess: () => {
			void client.invalidateQueries({ queryKey: socialKeys.relationships });
			void client.invalidateQueries({ queryKey: socialKeys.profileViews });
			// Ending a friendship hides the other person's feed events.
			void client.invalidateQueries({ queryKey: socialKeys.feed });
		},
	});
}

export function useRespondToRequest() {
	return useRelationshipMutation(async (body: RespondToRequestBody) => {
		const result = await friendsClient.respond(body);
		if (body.action === "accept") void offerPushAfterFriendship();
		return result;
	});
}
export function useAddFriendByHandle() {
	return useRelationshipMutation(async (handle: string) => {
		const result = await friendsClient.addByHandle(handle);
		if (result.outcome === "now_friends") {
			// A toast, because the field that sent it may unmount as the page
			// swaps its first-run hero for the friends list.
			toast.success(addByHandleMessage(result));
			void offerPushAfterFriendship();
		}
		return result;
	});
}

/** What the add-by-handle field says after a send. */
export function addByHandleMessage(result: AddFriendByHandleResult): string {
	if (result.outcome === "own_handle") return "That's your own handle.";
	const name = `@${result.handle}`;
	switch (result.outcome) {
		case "sent":
			return `Friend request sent to ${name}.`;
		case "already_pending":
			return `You already sent ${name} a request.`;
		case "already_friends":
			return `You're already friends with ${name}.`;
		case "now_friends":
			return `${name} had asked you too. You're now friends.`;
	}
}

/** Every way a handle can fail to reach someone reads the same, so a guess learns nothing. */
export function addByHandleErrorMessage(err: unknown): string {
	if (err instanceof AuthedFetchError) {
		const reason = socialErrorBody(err).reason;
		if (reason === "not_found" || reason === "invalid") return "No one with that handle.";
		// A server without the route answers 404 with no reason of its own.
		if (err.status === 404) return UNREACHABLE_MESSAGE;
	}
	return socialErrorMessage(err);
}

export function useCancelRequest() {
	return useRelationshipMutation(friendsClient.cancel);
}
export function useRemoveFriend() {
	return useRelationshipMutation(friendsClient.remove);
}
export function useBlockUser() {
	return useRelationshipMutation(friendsClient.block);
}
export function useUnblockUser() {
	return useRelationshipMutation(friendsClient.unblock);
}

export function useCurrentInvite(enabled = true) {
	return useQuery({
		queryKey: socialKeys.invite,
		queryFn: friendsClient.currentInvite,
		enabled,
		...socialQueryDefaults,
	});
}

function useInviteMutation<TVariables>(
	run: (variables: TVariables) => Promise<InviteInfo | { ok: true }>,
) {
	const client = useQueryClient();
	return useMutation({
		mutationFn: run,
		onSuccess: (result) => client.setQueryData(socialKeys.invite, "url" in result ? result : null),
	});
}

export function useCreateInvite() {
	return useInviteMutation(() => friendsClient.createInvite());
}
export function useRevokeInvite() {
	return useInviteMutation(() => friendsClient.revokeInvite());
}

export function useInvitePreview(token: string, enabled = true) {
	return useQuery({
		queryKey: socialKeys.invitePreview(token),
		queryFn: () => friendsClient.previewInvite(token),
		enabled,
		...socialQueryDefaults,
		refetchOnWindowFocus: false,
	});
}

async function previewInviteSignedOut(token: string): Promise<SignedOutInvitePreview> {
	const res = await fetch(`${SYNC_URL}${SOCIAL_API.invitePreviewSignedOut}`, {
		method: "POST",
		credentials: "omit",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ token }),
	});
	if (!res.ok) throw new AuthedFetchError(res.status, await res.text(), null);
	return res.json();
}

export function useSignedOutInvitePreview(token: string) {
	return useQuery({
		queryKey: socialKeys.invitePreviewSignedOut(token),
		queryFn: () => previewInviteSignedOut(token),
		enabled: SYNC_ENABLED,
		...socialQueryDefaults,
		refetchOnWindowFocus: false,
	});
}

export function useRedeemInvite() {
	const client = useQueryClient();
	return useMutation({
		mutationFn: friendsClient.redeemInvite,
		onSuccess: (preview, token) => {
			client.setQueryData(socialKeys.invitePreview(token), preview);
			void client.invalidateQueries({ queryKey: socialKeys.relationships });
			void offerPushAfterFriendship();
		},
	});
}
