import type { Tx } from "~/db";
import { revokePendingSharesBetween } from "./shares";

// Pending offers exist only between friends, so the friendship's end (by either
// side, by unfriending or by a block) is the one moment to withdraw them.
export async function withdrawShareOffers(tx: Tx, a: string, b: string): Promise<void> {
	await revokePendingSharesBetween(tx, a, b, new Date());
}
