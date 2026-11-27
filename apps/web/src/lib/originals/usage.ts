import { and, eq, gt, or, sql } from "drizzle-orm";
import type { DbExecutor } from "~/db";
import { syncOriginalFiles } from "~/db/schema";

/** A reservation is finished within this, renewed with every window of part URLs, or its space is free again. */
export const RESERVATION_TTL_MS = 60 * 60 * 1000;

export const isLiveReservation = (now = new Date()) =>
	and(eq(syncOriginalFiles.state, "pending"), gt(syncOriginalFiles.expiresAt, now));

/** Stored files, and reservations that have not expired, count in full. */
export async function originalUsage(exec: DbExecutor, userId: string): Promise<number> {
	const [row] = await exec
		.select({ used: sql<string>`COALESCE(SUM(${syncOriginalFiles.bytes}), 0)` })
		.from(syncOriginalFiles)
		.where(
			and(
				eq(syncOriginalFiles.userId, userId),
				or(eq(syncOriginalFiles.state, "ready"), isLiveReservation()),
			),
		);
	return Number(row?.used ?? 0);
}
