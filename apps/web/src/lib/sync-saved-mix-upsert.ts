import { SAVED_MIX_LIMIT, type SyncSavedMix } from "@lesefluss/core";
import { eq, sql } from "drizzle-orm";
import type { DbExecutor } from "~/db";
import { type NewSyncSavedMix, syncSavedMixes } from "~/db/schema";

/**
 * Last-write-wins upsert of pushed saved mixes, tombstones included. Unlike
 * the wishlist a tombstone is not final: a delete's Undo lifts it with a newer
 * stamp, and that must win on the other devices too. A mix that would take
 * the account past `SAVED_MIX_LIMIT` live mixes is dropped, and so is a
 * tombstone of a mix this server never had. Not clamped to
 * server time, for the reason given at `goalInsertValues`.
 */
export async function upsertSyncSavedMixes(
	exec: DbExecutor,
	userId: string,
	mixes: SyncSavedMix[],
): Promise<void> {
	const byId = new Map<string, SyncSavedMix>();
	for (const mix of mixes) {
		const seen = byId.get(mix.mixId);
		if (!seen || mix.updatedAt > seen.updatedAt) byId.set(mix.mixId, mix);
	}
	if (byId.size === 0) return;

	const stored = await exec
		.select({
			mixId: syncSavedMixes.mixId,
			deleted: syncSavedMixes.deleted,
			updatedAt: syncSavedMixes.updatedAt,
		})
		.from(syncSavedMixes)
		.where(eq(syncSavedMixes.userId, userId));
	const storedById = new Map(stored.map((row) => [row.mixId, row]));
	const live = new Set(stored.filter((row) => !row.deleted).map((row) => row.mixId));

	const accepted: SyncSavedMix[] = [];
	for (const mix of byId.values()) {
		const mine = storedById.get(mix.mixId);
		if (mine ? mix.updatedAt <= mine.updatedAt.getTime() : mix.deleted) continue;
		accepted.push(mix);
		if (mix.deleted) live.delete(mix.mixId);
	}
	const rows: NewSyncSavedMix[] = [];
	for (const mix of accepted) {
		if (!mix.deleted && !live.has(mix.mixId)) {
			if (live.size >= SAVED_MIX_LIMIT) continue;
			live.add(mix.mixId);
		}
		rows.push(savedMixInsertValues(userId, mix));
	}
	if (rows.length === 0) return;

	await exec
		.insert(syncSavedMixes)
		.values(rows)
		.onConflictDoUpdate({
			target: [syncSavedMixes.userId, syncSavedMixes.mixId],
			set: {
				name: sql`excluded.name`,
				mix: sql`excluded.mix`,
				deleted: sql`excluded.deleted`,
				createdAt: sql`excluded.created_at`,
				updatedAt: sql`excluded.updated_at`,
			},
			setWhere: sql`excluded.updated_at > sync_saved_mixes.updated_at`,
		});
}

function savedMixInsertValues(userId: string, mix: SyncSavedMix): NewSyncSavedMix {
	return {
		userId,
		mixId: mix.mixId,
		name: mix.name,
		mix: mix.mix,
		deleted: mix.deleted,
		createdAt: new Date(mix.createdAt),
		updatedAt: new Date(mix.updatedAt),
	};
}
