import { and, eq, gt, or, sql } from "drizzle-orm";
import type { DbExecutor } from "~/db";
import { syncBooks, syncOriginalFiles } from "~/db/schema";

/** A reservation is finished within this, renewed with every window of part URLs, or its space is free again. */
export const RESERVATION_TTL_MS = 60 * 60 * 1000;

export const isLiveReservation = (now = new Date()) =>
	and(eq(syncOriginalFiles.state, "pending"), gt(syncOriginalFiles.expiresAt, now));

const liveBooksOfFile = sql`FROM ${syncBooks} live
	WHERE live.user_id = ${syncOriginalFiles.userId}
	  AND live.source_sha256 = ${syncOriginalFiles.sha256}
	  AND NOT live.deleted`;

/**
 * A live book of the same account has the file's fingerprint. A row without
 * one neither counts nor lists, even while the store still holds its object;
 * books merged into another copy share its fingerprint.
 */
export const isReferenced = sql`EXISTS (SELECT 1 ${liveBooksOfFile})`;

export const liveTitle = sql<string>`(SELECT MIN(live.title) ${liveBooksOfFile})`;

/** Stored files, and reservations that have not expired, count in full while a live book has them. */
export async function originalUsage(exec: DbExecutor, userId: string): Promise<number> {
	const [row] = await exec
		.select({ used: sql<string>`COALESCE(SUM(${syncOriginalFiles.bytes}), 0)` })
		.from(syncOriginalFiles)
		.where(
			and(
				eq(syncOriginalFiles.userId, userId),
				or(eq(syncOriginalFiles.state, "ready"), isLiveReservation()),
				isReferenced,
			),
		);
	return Number(row?.used ?? 0);
}
