import type { Tx } from "~/db";
import type { SocialFriendRequest } from "~/db/schema";
import { withdrawBuddyInvites } from "./buddy-read-hooks";
import { endCollectionShares } from "./collection-share-hooks";
import {
	clearItemsOnBlock,
	notifyInviteUsed,
	notifyRequestReceived,
	settleRequestItems,
} from "./inbox-hooks";
import { withdrawShareOffers } from "./share-hooks";

export type RequestRemovalReason = "accepted" | "declined" | "cancelled" | "blocked";
export type FriendshipRemovalReason = "removed" | "blocked";

type Hooks<A extends unknown[]> = readonly ((tx: Tx, ...args: A) => Promise<void>)[];

/**
 * What other social features do on a friendship event. Every hook runs
 * inside the transaction of the write that triggered it, so a failing hook
 * rolls the write back. Account deletion removes rows by FK cascade and fires
 * none of these; features that must react to it hook into purgeUserSyncData.
 *
 * Listed here by name, never registered by an import's side effect: the package is
 * `sideEffects: false`, so a production build drops such an import (LESE-432.1). The hooks'
 * modules import this one's callers, so a hook must be a function declaration, which is
 * there before its module has run.
 */
export const socialHooks: {
	onRequestCreated: Hooks<[request: SocialFriendRequest]>;
	onRequestRemoved: Hooks<[request: SocialFriendRequest, reason: RequestRemovalReason]>;
	onFriendshipCreated: Hooks<[userLow: string, userHigh: string]>;
	onFriendshipRemoved: Hooks<[a: string, b: string, reason: FriendshipRemovalReason]>;
	/** Fires on every new block, whether or not a friendship or request existed. */
	onBlock: Hooks<[blockerId: string, blockedId: string]>;
	/** Fires after an invite link created a friendship; the owner is the one who did not act. */
	onInviteRedeemed: Hooks<[ownerId: string, redeemerId: string]>;
} = {
	onRequestCreated: [notifyRequestReceived],
	onRequestRemoved: [settleRequestItems],
	onFriendshipCreated: [],
	onFriendshipRemoved: [withdrawShareOffers, endCollectionShares, withdrawBuddyInvites],
	onBlock: [clearItemsOnBlock, withdrawBuddyInvites],
	onInviteRedeemed: [notifyInviteUsed],
};

export async function runHooks<A extends unknown[]>(
	hooks: readonly ((...args: A) => Promise<void>)[],
	...args: A
): Promise<void> {
	for (const hook of hooks) await hook(...args);
}
