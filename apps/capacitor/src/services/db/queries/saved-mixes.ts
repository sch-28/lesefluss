import { type AmbienceMix, parseAmbienceMix, serializeAmbienceMix } from "@lesefluss/core";
import { desc, eq, sql } from "drizzle-orm";
import { serverNow } from "../../sync/server-clock";
import { db } from "../index";
import { type SavedMixRow, savedMixes } from "../schema";

export type SavedMix = { id: string; name: string; mix: AmbienceMix };

/** 6 bound columns per row keep a chunk under SQLite's 999 parameters. */
const CHUNK_SIZE = 100;

/** Always newer than the row's own stamp, which a clock that ran ahead may have set. */
const nextStamp = (now: number) => sql<number>`max(${now}, ${savedMixes.updatedAt} + 1)`;

/** Without tombstones, the one saved last first. */
export async function getSavedMixes(): Promise<SavedMix[]> {
	const rows = await db
		.select()
		.from(savedMixes)
		.where(eq(savedMixes.deleted, false))
		.orderBy(desc(savedMixes.createdAt), desc(savedMixes.id));
	return rows.map(({ id, name, mix }) => ({ id, name, mix: parseAmbienceMix(mix) }));
}

export async function addSavedMix({ id, name, mix }: SavedMix, now = serverNow()): Promise<void> {
	await db
		.insert(savedMixes)
		.values({ id, name, mix: serializeAmbienceMix(mix), createdAt: now, updatedAt: now });
}

export async function renameSavedMix(id: string, name: string, now = serverNow()): Promise<void> {
	await db
		.update(savedMixes)
		.set({ name, updatedAt: nextStamp(now) })
		.where(eq(savedMixes.id, id));
}

/** New sounds under the same name; `createdAt` stays, and with it the mix's place in the list. */
export async function updateSavedMix(id: string, mix: AmbienceMix, now = serverNow()) {
	await db
		.update(savedMixes)
		.set({ mix: serializeAmbienceMix(mix), updatedAt: nextStamp(now) })
		.where(eq(savedMixes.id, id));
}

/** Delete tombstones a mix; its Undo lifts the tombstone. */
export async function setSavedMixDeleted(id: string, deleted: boolean, now = serverNow()) {
	await db
		.update(savedMixes)
		.set({ deleted, updatedAt: nextStamp(now) })
		.where(eq(savedMixes.id, id));
}

/** Tombstones included: a push always resends them so deletes reach the server. */
export async function getAllSavedMixesForSync(): Promise<SavedMixRow[]> {
	return db.select().from(savedMixes);
}

/** Last-write-wins on `updatedAt`, tombstones included. */
export async function upsertSavedMixes(rows: SavedMixRow[]): Promise<void> {
	for (let i = 0; i < rows.length; i += CHUNK_SIZE) {
		await db
			.insert(savedMixes)
			.values(rows.slice(i, i + CHUNK_SIZE))
			.onConflictDoUpdate({
				target: savedMixes.id,
				set: {
					name: sql`excluded.name`,
					mix: sql`excluded.mix`,
					deleted: sql`excluded.deleted`,
					createdAt: sql`excluded.created_at`,
					updatedAt: sql`excluded.updated_at`,
				},
				where: sql`${savedMixes.updatedAt} < excluded.updated_at`,
			});
	}
}
