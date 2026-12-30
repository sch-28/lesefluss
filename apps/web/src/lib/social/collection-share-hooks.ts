import type { Tx } from "~/db";
import { endCollectionSharesBetween } from "./collection-shares";

// A share exists only between friends, so the friendship's end (by either side,
// by unfriending or by a block) ends it: no offer stays open, no update follows.
export async function endCollectionShares(tx: Tx, a: string, b: string): Promise<void> {
	await endCollectionSharesBetween(tx, a, b, new Date());
}
