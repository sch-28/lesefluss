import { and, eq, isNotNull, lt, sql } from "drizzle-orm";
import { db } from "~/db";
import { syncBlobs, syncBlobUploads, syncBooks } from "~/db/schema";
import { lockBlob, readsImage, UPLOAD_RETAIN_MS } from "./access";
import { type BlobStore, blobKey, getBlobStore, uploadKey } from "./blob-store";

/**
 * How long an image no live book can read is kept: a book deleted and pushed
 * again, or a copy accepted meanwhile, finds it still there.
 */
export const UNREFERENCED_GRACE_MS = 24 * 60 * 60 * 1000;
const SWEEP_INTERVAL_MS = 60 * 60 * 1000;
const BATCH = 500;

/** A book naming a hash its account and origin never held keeps nothing alive, as it reads nothing. */
const isPlaced = sql`EXISTS (
	SELECT 1 FROM ${syncBooks} bk WHERE NOT bk.deleted AND ${readsImage(sql.raw("bk"), syncBlobs.sha256)}
)`;

/** Drops expired uploads, then the images no live book could read for the grace period. */
export async function sweepBlobs(store: BlobStore, now = new Date()): Promise<void> {
	const expired = await db
		.delete(syncBlobUploads)
		.where(lt(syncBlobUploads.createdAt, new Date(now.getTime() - UPLOAD_RETAIN_MS)))
		.returning({ id: syncBlobUploads.id });
	for (const { id } of expired) await store.remove(uploadKey(id)).catch(() => {});

	await db.execute(sql`
		UPDATE ${syncBlobs} SET unreferenced_since = CASE
			WHEN ${isPlaced} THEN NULL
			ELSE COALESCE(unreferenced_since, ${now.toISOString()}::timestamp)
		END
		WHERE CASE WHEN ${isPlaced} THEN unreferenced_since IS NOT NULL ELSE unreferenced_since IS NULL END
	`);

	const due = await db
		.select({ sha256: syncBlobs.sha256 })
		.from(syncBlobs)
		.where(
			and(
				isNotNull(syncBlobs.unreferencedSince),
				lt(syncBlobs.unreferencedSince, new Date(now.getTime() - UNREFERENCED_GRACE_MS)),
			),
		)
		.limit(BATCH);
	for (const { sha256 } of due) {
		try {
			await db.transaction(async (tx) => {
				await lockBlob(tx, sha256);
				const [still] = await tx
					.select({ sha256: syncBlobs.sha256 })
					.from(syncBlobs)
					.where(
						and(
							eq(syncBlobs.sha256, sha256),
							isNotNull(syncBlobs.unreferencedSince),
							sql`NOT ${isPlaced}`,
						),
					);
				if (!still) return;
				await store.remove(blobKey(sha256));
				await tx.delete(syncBlobs).where(eq(syncBlobs.sha256, sha256));
			});
		} catch (error) {
			console.error(`blobs: sweeping ${sha256} failed`, error);
		}
	}
}

let sweeper: ReturnType<typeof setInterval> | null = null;

/** One loop per server process; a no-op without a blob store. */
export function startBlobSweeper(): void {
	if (sweeper) return;
	const store = getBlobStore();
	if (!store) return;
	let isSweeping = false;
	sweeper = setInterval(() => {
		if (isSweeping) return;
		isSweeping = true;
		sweepBlobs(store)
			.catch((error) => console.error("blobs: sweep failed", error))
			.finally(() => {
				isSweeping = false;
			});
	}, SWEEP_INTERVAL_MS);
	sweeper.unref?.();
}
