import { and, asc, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import type { DbExecutor, Tx } from "~/db";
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

/**
 * A text book's original: every live book with the fingerprint reads converted
 * text, which stays canonical. The lower tier of the quota (LESE-397.6).
 */
export const isTextBookOriginal = sql`(${isReferenced} AND NOT EXISTS (SELECT 1 ${liveBooksOfFile} AND live.position_unit = 'page'))`;

/** Sent unasked and still a text book's original: the lower tier of the quota. */
export const yieldsRoom = sql`(${syncOriginalFiles.yields} AND ${isTextBookOriginal})`;

const evictable = (userId: string) =>
	and(
		eq(syncOriginalFiles.userId, userId),
		eq(syncOriginalFiles.state, "ready"),
		isNull(syncOriginalFiles.removingSince),
		yieldsRoom,
	);

/** The bytes `evictTextOriginals` could free. */
export async function textOriginalUsage(exec: DbExecutor, userId: string): Promise<number> {
	const [row] = await exec
		.select({ used: sql<string>`COALESCE(SUM(${syncOriginalFiles.bytes}), 0)` })
		.from(syncOriginalFiles)
		.where(evictable(userId));
	return Number(row?.used ?? 0);
}

/**
 * Frees at least `bytesNeeded` of text books' originals, oldest first, or all
 * of them. Each turns into a lapsed reservation: it stops counting at once,
 * stops being listed or served, the sweep removes its object, and a later
 * upload of the same file starts over. The caller holds `lockContentQuota`.
 * Returns the bytes freed.
 */
export async function evictTextOriginals(
	tx: Tx,
	userId: string,
	bytesNeeded: number,
	now = new Date(),
): Promise<number> {
	if (bytesNeeded <= 0) return 0;
	const rows = await tx
		.select({ id: syncOriginalFiles.id, bytes: syncOriginalFiles.bytes })
		.from(syncOriginalFiles)
		.where(evictable(userId))
		.orderBy(asc(syncOriginalFiles.finishedAt), asc(syncOriginalFiles.id));
	const picked: string[] = [];
	let picking = 0;
	for (const row of rows) {
		if (picking >= bytesNeeded) break;
		picked.push(row.id);
		picking += row.bytes;
	}
	if (picked.length === 0) return 0;
	return lapse(tx, and(evictable(userId), inArray(syncOriginalFiles.id, picked)), now);
}

/** "Remove all" in Settings: every text book's original of the account goes. Returns the bytes freed. */
export function evictAllTextOriginals(tx: Tx, userId: string, now = new Date()): Promise<number> {
	return lapse(tx, evictable(userId), now);
}

async function lapse(tx: Tx, which: ReturnType<typeof and>, now: Date): Promise<number> {
	const lapsed = await tx
		.update(syncOriginalFiles)
		.set({ state: "pending", expiresAt: new Date(now.getTime() - 1), completingSince: null })
		.where(which)
		.returning({ bytes: syncOriginalFiles.bytes });
	return lapsed.reduce((sum, row) => sum + row.bytes, 0);
}
