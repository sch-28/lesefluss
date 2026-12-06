import { db } from "~/db";
import { isSharingSuspended } from "~/lib/moderation/restrictions";
import { areFriends, identityOf, loadSocialUsers } from "~/lib/social/relationship";
import type { PairAdmission } from "./store";

/** Whether `joinerId` may join the account pairing `initiatorId` started, and who both are. */
export type PairGate = (initiatorId: string, joinerId: string) => Promise<PairAdmission | null>;

export const friendsPairGate: PairGate = async (initiatorId, joinerId) => {
	if (!(await areFriends(db, initiatorId, joinerId))) return null;
	if (await isSharingSuspended(initiatorId)) return null;
	const users = await loadSocialUsers(db, [initiatorId, joinerId]);
	const initiator = users.get(initiatorId);
	const joiner = users.get(joinerId);
	if (!initiator || !joiner) return null;
	return { initiator: identityOf(initiator), joiner: identityOf(joiner) };
};
