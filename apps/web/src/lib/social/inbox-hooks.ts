import type { Tx } from "~/db";
import type { SocialFriendRequest } from "~/db/schema";
import type { RequestRemovalReason } from "./hooks";
import {
	createNotification,
	deleteNotificationsBetween,
	deleteNotificationsForSubject,
	markSubjectRead,
} from "./inbox";

export async function notifyRequestReceived(tx: Tx, request: SocialFriendRequest): Promise<void> {
	await createNotification(tx, {
		recipientId: request.addresseeId,
		actorId: request.requesterId,
		type: "friend_request_received",
		subjectId: request.id,
	});
}

// The recipient's own decision stays in their inbox as a read item; a cancel or
// block leaves nothing to show. Only an accept tells the sender anything, which
// keeps declines, cancels and blocks silent.
export async function settleRequestItems(
	tx: Tx,
	request: SocialFriendRequest,
	reason: RequestRemovalReason,
): Promise<void> {
	if (reason === "cancelled" || reason === "blocked") {
		await deleteNotificationsForSubject(tx, "friend_request_received", request.id);
		return;
	}
	await markSubjectRead(tx, "friend_request_received", request.id);
	if (reason === "accepted") {
		await createNotification(tx, {
			recipientId: request.requesterId,
			actorId: request.addresseeId,
			type: "friend_request_accepted",
			subjectId: request.id,
		});
	}
}

export async function clearItemsOnBlock(
	tx: Tx,
	blockerId: string,
	blockedId: string,
): Promise<void> {
	await deleteNotificationsBetween(tx, blockerId, blockedId);
}

export async function notifyInviteUsed(tx: Tx, ownerId: string, redeemerId: string): Promise<void> {
	await createNotification(tx, {
		recipientId: ownerId,
		actorId: redeemerId,
		type: "friend_joined_via_invite",
		subjectId: redeemerId,
	});
}
