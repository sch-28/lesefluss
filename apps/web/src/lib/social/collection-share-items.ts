import type { CollectionShareItemState, InboxSubject } from "@lesefluss/core";
import { inArray } from "drizzle-orm";
import type { DbExecutor } from "~/db";
import { type SocialCollectionShare, socialCollectionShare } from "~/db/schema";
import { isSharingSuspended } from "~/lib/moderation/restrictions";
import { areFriends } from "./relationship";

/** Whether the recipient may still take the list: both are friends and the sender may share. */
export async function canReceiveCollectionShare(
	exec: DbExecutor,
	share: Pick<SocialCollectionShare, "senderId" | "recipientId">,
	now: Date,
): Promise<boolean> {
	return (
		(await areFriends(exec, share.recipientId, share.senderId, now)) &&
		!(await isSharingSuspended(share.senderId, now, exec))
	);
}

/** The live state and list card for a page of collection-share inbox items. */
export async function collectionShareSubjectsFor(
	exec: DbExecutor,
	shareIds: string[],
	now: Date,
): Promise<Map<string, InboxSubject>> {
	const out = new Map<string, InboxSubject>();
	if (shareIds.length === 0) return out;
	const shares = await exec
		.select()
		.from(socialCollectionShare)
		.where(inArray(socialCollectionShare.id, shareIds));
	for (const share of shares) {
		let state: CollectionShareItemState;
		if (share.status === "declined" || share.status === "closed") state = "declined";
		else if (share.status !== "pending" && share.status !== "accepted") state = "unavailable";
		else if (!(await canReceiveCollectionShare(exec, share, now))) state = "unavailable";
		else state = share.status;
		out.set(share.id, {
			kind: "collection_share",
			shareId: share.id,
			state,
			name: share.name,
			entryCount: share.entryCount,
			copyCollectionId: state === "accepted" ? share.copyCollectionId : null,
			...(share.readTogetherBy === share.senderId ? { readTogether: true as const } : {}),
			...(share.entries?.some((e) => e.storage) ? { storagePlaces: true as const } : {}),
		});
	}
	return out;
}
