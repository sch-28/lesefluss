import {
	type OwnHighlightShare,
	type OwnHighlightSharesResponse,
	type ProfileHighlightShareBody,
	profileHighlightErrorMessage,
	SOCIAL_API,
} from "@lesefluss/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { log } from "../../utils/log";
import { noAnswerMessage } from "../../utils/network-error";
import { AuthedFetchError, authedFetch } from "../authed-fetch";
import { bookKeys, socialKeys, syncKeys } from "../db/hooks/query-keys";
import { queries } from "../db/queries";
import type { Highlight } from "../db/schema";
import { pushSync } from "../sync";
import { asksServerHighlightShares, getServerSharesHighlights } from "../sync/server-shares";
import { socialQueryDefaults } from "./cache";
import { socialErrorBody } from "./profile";

async function post(path: string, body: unknown): Promise<void> {
	await authedFetch(path, { method: "POST", body: JSON.stringify(body) });
}

/**
 * Sends the highlight to the server before a share asks for it. Quiet: no
 * "Synced" toast and it never throws; a failed push is recorded like any
 * background push, and the server refuses the share with its own reason.
 */
export async function pushBeforeShare(): Promise<void> {
	await pushSync().catch((err) => log.warn("social", "push before share failed:", err));
}

export const profileHighlightsClient = {
	list: async (): Promise<OwnHighlightSharesResponse> => {
		const res = await authedFetch(SOCIAL_API.highlightShares);
		return res.json();
	},
	share: (body: ProfileHighlightShareBody) => post(SOCIAL_API.highlightShare, body),
	unshare: (highlightId: string) => post(SOCIAL_API.highlightUnshare, { highlightId }),
};

/** What a refused or failed share request shows in the sheet. */
export function highlightShareErrorMessage(err: unknown): string {
	if (err instanceof AuthedFetchError) {
		return profileHighlightErrorMessage(
			err.status === 429 ? "rate_limited" : socialErrorBody(err).reason,
		);
	}
	if (err instanceof TypeError) return noAnswerMessage();
	return profileHighlightErrorMessage(undefined);
}

/** Whether the server shares highlights with friends; null before any pull, undefined until read. */
export function useServerSharesHighlights(): boolean | null | undefined {
	return useQuery({
		queryKey: syncKeys.serverSharesHighlights,
		queryFn: () => getServerSharesHighlights().catch(() => null),
	}).data;
}

/**
 * Not asked of a server a pull found without highlight sharing: it would refuse every
 * page view. Before the first pull it is asked, and a refusal reads as unknown.
 */
export function useOwnHighlightShares(enabled = true) {
	const serverSharing = useServerSharesHighlights();
	return useQuery({
		queryKey: socialKeys.highlightShares,
		queryFn: profileHighlightsClient.list,
		enabled: enabled && asksServerHighlightShares(serverSharing),
		...socialQueryDefaults,
	});
}

const NONE: ReadonlySet<string> = new Set();

/** Ids of the highlights shared with friends, for a "Shared" mark; empty while unknown. */
export function useSharedHighlightIds(enabled: boolean): ReadonlySet<string> {
	const { data } = useOwnHighlightShares(enabled);
	return useMemo(() => (data ? new Set(data.shares.map((s) => s.highlightId)) : NONE), [data]);
}

function useInvalidateShared() {
	const client = useQueryClient();
	return () => {
		void client.invalidateQueries({ queryKey: socialKeys.highlightShares });
		void client.invalidateQueries({ queryKey: socialKeys.profileViews });
		void client.invalidateQueries({ queryKey: socialKeys.feed });
	};
}

/**
 * Shares a highlight, or changes the options of one already shared. The server
 * only knows highlights that reached it with text, so a missing text is filled
 * first and the change pushed before the request.
 */
export function useShareProfileHighlight() {
	const client = useQueryClient();
	const invalidate = useInvalidateShared();
	return useMutation({
		mutationFn: async (input: {
			highlight: Highlight;
			text: string;
			includeNote: boolean;
			isSpoiler: boolean;
			/** An option change on a live share: the server has the highlight already. */
			isShared: boolean;
		}) => {
			const { highlight } = input;
			if (!highlight.text && input.text) {
				await queries.updateHighlight(highlight.id, { text: input.text });
				await client.invalidateQueries({ queryKey: bookKeys.highlights(highlight.bookId) });
			}
			if (!input.isShared) await pushBeforeShare();
			await profileHighlightsClient.share({
				highlightId: highlight.id,
				includeNote: input.includeNote,
				isSpoiler: input.isSpoiler,
			});
		},
		onSuccess: invalidate,
	});
}

export function useUnshareProfileHighlight() {
	const invalidate = useInvalidateShared();
	return useMutation({ mutationFn: profileHighlightsClient.unshare, onSuccess: invalidate });
}

/** Removes every share, e.g. before highlight sync stops and the server's copies go stale. */
export async function unshareAll(shares: readonly OwnHighlightShare[]): Promise<void> {
	for (const share of shares) await profileHighlightsClient.unshare(share.highlightId);
}
