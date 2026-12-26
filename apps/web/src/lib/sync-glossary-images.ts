import type { SyncGlossaryEntry } from "@lesefluss/core";
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import type { DbExecutor } from "~/db";
import { syncGlossaryEntries } from "~/db/schema";
import { admitPictures } from "~/lib/picture-admission";

// Keeps each statement well under Postgres's 65535 bind parameters.
const CHUNK = 1000;

/**
 * The pushed entries with each new picture that does not fit `roomBytes` of
 * the content quota left out (the stored one stays), and those entries' ids.
 */
export async function admitGlossaryImages(
	exec: DbExecutor,
	userId: string,
	entries: readonly SyncGlossaryEntry[],
	roomBytes: number,
): Promise<{ admitted: SyncGlossaryEntry[]; refused: string[]; grownBytes: number }> {
	return admitPictures(
		entries,
		{
			idOf: (e) => e.entryId,
			pictureOf: (e) => (e.deleted ? null : (e.image ?? null)),
			without: (e) => ({ ...e, image: undefined }),
		},
		roomBytes,
		await storedImageBytes(exec, userId, entries),
	);
}

async function storedImageBytes(
	exec: DbExecutor,
	userId: string,
	entries: readonly SyncGlossaryEntry[],
): Promise<Map<string, number>> {
	const ids = entries.filter((e) => e.image && !e.deleted).map((e) => e.entryId);
	const stored = new Map<string, number>();
	for (let i = 0; i < ids.length; i += CHUNK) {
		const rows = await exec
			.select({
				entryId: syncGlossaryEntries.entryId,
				bytes: sql<number>`octet_length(${syncGlossaryEntries.image})`,
			})
			.from(syncGlossaryEntries)
			.where(
				and(
					eq(syncGlossaryEntries.userId, userId),
					inArray(syncGlossaryEntries.entryId, ids.slice(i, i + CHUNK)),
					isNotNull(syncGlossaryEntries.image),
				),
			);
		for (const row of rows) stored.set(row.entryId, Number(row.bytes));
	}
	return stored;
}
