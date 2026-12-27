import type { Tx } from "~/db";
import { cancelInvitesBetween } from "./buddy-reads";

// A pending invite needs the friendship to be taken, so its end (or a block) frees the
// seat and removes the item instead of leaving a dead invite until it expires.
export async function withdrawBuddyInvites(tx: Tx, a: string, b: string): Promise<void> {
	await cancelInvitesBetween(tx, a, b, new Date());
}
