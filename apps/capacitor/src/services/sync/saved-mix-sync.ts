import { SAVED_MIXES_PUSH_MAX, type SyncSavedMix, SyncSavedMixSchema } from "@lesefluss/core";
import type { SavedMixRow } from "../db/schema";

export function savedMixToSync({ id, ...row }: SavedMixRow): SyncSavedMix {
	return { mixId: id, ...row };
}

/**
 * Newest wins, tombstones included: a delete's Undo lifts the tombstone with a newer stamp. A
 * server tombstone for a mix this device never had is skipped. Rows are untrusted.
 */
export function buildSavedMixMerge(
	local: SavedMixRow[],
	server: unknown[],
): { upserts: SavedMixRow[]; rejected: number } {
	const localById = new Map(local.map((row) => [row.id, row]));
	const upserts: SavedMixRow[] = [];
	let rejected = 0;
	for (const raw of server) {
		const parsed = SyncSavedMixSchema.safeParse(raw);
		if (!parsed.success) {
			rejected++;
			continue;
		}
		const { mixId, ...mix } = parsed.data;
		const mine = localById.get(mixId);
		if (!mine && mix.deleted) continue;
		if (mine && mix.updatedAt <= mine.updatedAt) continue;
		upserts.push({ id: mixId, ...mix });
	}
	return { upserts, rejected };
}

/** Tombstones included, live mixes first past the cap. An invalid row stays local: one would 400 the whole push. */
export function pushableSavedMixes(local: SavedMixRow[]) {
	const rows = local.map(savedMixToSync);
	const valid = rows.filter((row) => SyncSavedMixSchema.safeParse(row).success);
	const savedMixes = valid
		.sort((a, b) => Number(a.deleted) - Number(b.deleted) || b.updatedAt - a.updatedAt)
		.slice(0, SAVED_MIXES_PUSH_MAX);
	return { savedMixes, rejected: rows.length - valid.length };
}
