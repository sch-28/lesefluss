import { type AnyColumn, and, eq, gt, isNull, type SQL, sql } from "drizzle-orm";
import type { DbExecutor, Tx } from "~/db";
import { syncBlobHolders, syncBlobs, syncBlobUploads, syncBooks } from "~/db/schema";

/** An upload is finalized within this, or it no longer counts and finalize refuses it. */
export const UPLOAD_TTL_MS = 60 * 60 * 1000;
export const PUT_URL_SECONDS = 10 * 60;
/**
 * A signed PUT stays usable after its upload closes, so the staging object is
 * only removed once no URL for it can still write there.
 */
export const UPLOAD_RETAIN_MS = UPLOAD_TTL_MS + PUT_URL_SECONDS * 1000;

export const isLiveUpload = () =>
	and(
		isNull(syncBlobUploads.closedAt),
		gt(syncBlobUploads.createdAt, new Date(Date.now() - UPLOAD_TTL_MS)),
	);

const IMAGE_PATH = sql.raw(`'$.imageAnchors[*].image'`);

/** Must match the expression of `sync_books_image_keys_idx`, or the index goes unused. */
const imageKeysOf = (book: SQL) => sql`jsonb_path_query_array(${book}.markup, ${IMAGE_PATH})`;

const sha = (sha256: string | AnyColumn | SQL) =>
	typeof sha256 === "string" ? sql`${sha256}::text` : sql`${sha256}`;

const placesIn = (book: SQL, sha256: string | AnyColumn | SQL) =>
	sql`${imageKeysOf(book)} @> jsonb_build_array(${sha(sha256)})`;

/**
 * The one rule access, quota and sweep share: the book places the image, and
 * its account or its origin proved it holds the bytes. A book naming a hash it
 * was never given reads nothing, so a hash is no key to someone else's image.
 */
export const readsImage = (book: SQL, sha256: string | AnyColumn | SQL) => sql`(
	${placesIn(book, sha256)}
	AND EXISTS (
		SELECT 1 FROM ${syncBlobHolders} rh
		WHERE rh.sha256 = ${sha(sha256)} AND rh.user_id IN (${book}.user_id, ${book}.origin_user_id)
	)
)`;

const syncBooksRef = sql`${syncBooks}`;

/** Whether one of the account's live books places the image. */
export async function referencesBlob(
	exec: DbExecutor,
	userId: string,
	sha256: string,
): Promise<boolean> {
	const rows = await exec
		.select({ one: sql`1` })
		.from(syncBooks)
		.where(
			and(
				eq(syncBooks.userId, userId),
				eq(syncBooks.deleted, false),
				placesIn(syncBooksRef, sha256),
			),
		)
		.limit(1);
	return rows.length > 0;
}

/** The stored blob, when one of the account's live books reads it. */
export async function readableBlob(exec: DbExecutor, userId: string, sha256: string) {
	const [row] = await exec
		.select({
			sha256: syncBlobs.sha256,
			bytes: syncBlobs.bytes,
			mime: syncBlobs.mime,
			width: syncBlobs.width,
			height: syncBlobs.height,
		})
		.from(syncBooks)
		.innerJoin(syncBlobs, eq(syncBlobs.sha256, sha256))
		.where(
			and(
				eq(syncBooks.userId, userId),
				eq(syncBooks.deleted, false),
				readsImage(syncBooksRef, sha256),
			),
		)
		.limit(1);
	return row ?? null;
}

const bk = sql.raw("bk");
const src = sql.raw("src");
const mine = sql.raw("mine");
const blobSha = sql.raw("b.sha256");

/**
 * What the account's images count against its quota: every image it can read,
 * once however many of its books place it (a share copy's included), every
 * image it uploaded that no live book can read any more (until the sweep
 * removes it, so dropping and re-uploading images frees nothing), and every
 * upload it has signed and not finalized.
 */
export async function blobUsage(exec: DbExecutor, userId: string): Promise<number> {
	const result = await exec.execute<{ used: string }>(sql`
		SELECT
			COALESCE((
				SELECT SUM(readable.bytes) FROM (
					SELECT DISTINCT b.sha256, b.bytes
					FROM ${syncBooks} bk
					CROSS JOIN LATERAL jsonb_array_elements_text(${imageKeysOf(bk)}) AS placed(sha256)
					JOIN ${syncBlobs} b ON b.sha256 = placed.sha256
					WHERE bk.user_id = ${userId} AND NOT bk.deleted AND bk.markup IS NOT NULL
					  AND ${readsImage(bk, blobSha)}
				) AS readable
			), 0)
			+ COALESCE((
				SELECT SUM(b.bytes) FROM ${syncBlobHolders} h
				JOIN ${syncBlobs} b ON b.sha256 = h.sha256
				WHERE h.user_id = ${userId}
				  AND NOT EXISTS (
					SELECT 1 FROM ${syncBooks} bk WHERE NOT bk.deleted AND ${readsImage(bk, blobSha)}
				  )
			), 0)
			+ COALESCE((
				SELECT SUM(${syncBlobUploads.bytes}) FROM ${syncBlobUploads}
				WHERE ${syncBlobUploads.userId} = ${userId} AND ${isLiveUpload()}
			), 0) AS used
	`);
	return Number(result.rows[0]?.used ?? 0);
}

/**
 * The bytes a share copy of the source book adds to the recipient's images:
 * those the copy will read through the source's origin that the recipient
 * cannot read yet.
 */
export async function copyBlobBytes(
	tx: Tx,
	sourceUserId: string,
	sourceBookId: string,
	recipientId: string,
): Promise<number> {
	const result = await tx.execute<{ bytes: string }>(sql`
		SELECT COALESCE(SUM(added.bytes), 0) AS bytes FROM (
			SELECT DISTINCT b.sha256, b.bytes
			FROM ${syncBooks} src
			CROSS JOIN LATERAL jsonb_array_elements_text(${imageKeysOf(src)}) AS placed(sha256)
			JOIN ${syncBlobs} b ON b.sha256 = placed.sha256
			WHERE src.user_id = ${sourceUserId} AND src.book_id = ${sourceBookId} AND src.markup IS NOT NULL
			  AND EXISTS (
				SELECT 1 FROM ${syncBlobHolders} h
				WHERE h.sha256 = b.sha256 AND h.user_id IN (${recipientId}, src.origin_user_id)
			  )
			  AND NOT EXISTS (
				SELECT 1 FROM ${syncBooks} mine
				WHERE mine.user_id = ${recipientId} AND NOT mine.deleted AND ${readsImage(mine, blobSha)}
			  )
		) AS added
	`);
	return Number(result.rows[0]?.bytes ?? 0);
}

/** Serialises storing and sweeping one blob across accounts. */
export async function lockBlob(tx: Tx, sha256: string): Promise<void> {
	await tx.execute(
		sql`SELECT pg_advisory_xact_lock(hashtextextended(${`sync-blob:${sha256}`}, 0))`,
	);
}

export function liveUploadOf(exec: DbExecutor, userId: string, uploadId: string) {
	return exec
		.select()
		.from(syncBlobUploads)
		.where(
			and(eq(syncBlobUploads.id, uploadId), eq(syncBlobUploads.userId, userId), isLiveUpload()),
		)
		.limit(1)
		.then((rows) => rows[0] ?? null);
}
