import {
	BLOB_STORE_NOT_CONFIGURED,
	CONTENT_QUOTA_EXCEEDED,
	ORIGINAL_MAX_PARTS,
	ORIGINAL_PART_BYTES,
	ORIGINAL_PART_WINDOW,
	type OriginalCompleteResponse,
	type OriginalDownloadResponse,
	type OriginalIncomplete,
	type OriginalListResponse,
	type OriginalPartsResponse,
	type OriginalQuotaExceeded,
	type OriginalReserveResponse,
	originalPartBytes,
	originalPartCount,
	SHA256_HEX,
} from "@lesefluss/core";
import { and, count, desc, eq, isNotNull, isNull, lt, not, or, sql } from "drizzle-orm";
import { z } from "zod";
import { type DbExecutor, db, type Tx } from "~/db";
import { syncBooks, syncOriginalFiles } from "~/db/schema";
import {
	contentQuotaBytes,
	contentUsage,
	lockContentQuota,
	usageMakingRoom,
} from "~/lib/content-quota";
import { checkLimit } from "~/lib/rate-limit";
import { originalReadableByCopy } from "~/lib/social/page-book-copy";
import {
	compositeSha256,
	getOriginalStore,
	type OriginalStore,
	originalKey,
	type StoredPart,
	sha256Base64,
} from "./original-store";
import {
	evictAllTextOriginals,
	isLiveReservation,
	isReferenced,
	liveTitle,
	originalUsage,
	RESERVATION_TTL_MS,
	textOriginalUsage,
	yieldsRoom,
} from "./usage";

/** Shorter than the reservation, so a live reservation always outlives every URL signed for it. */
export const PART_URL_SECONDS = 30 * 60;
const GET_URL_SECONDS = 15 * 60;
/** Separate from the image uploads' cap: a few files at a time, each of them large. */
export const MAX_PENDING_ORIGINALS = 4;
/** A complete call that died mid-way stops blocking the next one after this. */
export const COMPLETE_CLAIM_MS = 5 * 60 * 1000;
/** A removal that died mid-way stops holding its file after this. */
export const REMOVE_CLAIM_MS = 5 * 60 * 1000;

type OriginalRow = typeof syncOriginalFiles.$inferSelect;

const NO_STORE = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
	Response.json(body, { status, headers: { ...NO_STORE, ...headers } });

const notFound = () => json({ error: "Not found" }, 404);

const LIMITS = {
	reserve: 30,
	parts: 240,
	complete: 30,
	download: 120,
	list: 60,
	remove: 60,
} as const;

/** Rate limit and store presence, the same for every original route. */
export function originalRouteGuard(
	userId: string,
	route: keyof typeof LIMITS,
): { store: OriginalStore } | { response: Response } {
	const { ok, retryAfter } = checkLimit(`sync-originals-${route}:${userId}`, {
		max: LIMITS[route],
		windowMs: 60_000,
	});
	if (!ok) {
		return {
			response: json(
				{ error: "Too many requests" },
				429,
				retryAfter ? { "Retry-After": String(retryAfter) } : {},
			),
		};
	}
	const store = getOriginalStore();
	if (!store) {
		return {
			response: json(
				{ error: "File sync is not set up on this server", code: BLOB_STORE_NOT_CONFIGURED },
				503,
			),
		};
	}
	return { store };
}

/** Serialises reserving and dropping one file of one account. Take it before `lockContentQuota`. */
async function lockOriginal(tx: Tx, userId: string, sha256: string): Promise<void> {
	await tx.execute(
		sql`SELECT pg_advisory_xact_lock(hashtextextended(${`original:${userId}:${sha256}`}, 0))`,
	);
}

const bookId = z.string().min(1).max(200);
const sha256Hex = z.string().regex(SHA256_HEX);

const reserveBody = z
	.object({
		bookId,
		sha256: sha256Hex,
		bytes: z
			.number()
			.int()
			.min(1)
			.max(ORIGINAL_MAX_PARTS * ORIGINAL_PART_BYTES),
		partBytes: z.literal(ORIGINAL_PART_BYTES),
		parts: z.array(sha256Hex).min(1).max(ORIGINAL_MAX_PARTS),
		unasked: z.boolean().optional(),
	})
	.refine((body) => body.parts.length === originalPartCount(body.bytes))
	// One part is the whole file, so its hash is the fingerprint; with more, the store can only
	// check the parts, and the downloading device checks the file (LESE-264.5).
	.refine((body) => body.parts.length > 1 || body.parts[0] === body.sha256);

/** The fingerprint of one of the account's own live books, or null. */
async function liveBookSha256(
	exec: DbExecutor,
	userId: string,
	id: string,
	{ originalOnly = false } = {},
): Promise<string | null> {
	const [book] = await exec
		.select({ sha256: syncBooks.sourceSha256 })
		.from(syncBooks)
		.where(
			and(
				eq(syncBooks.userId, userId),
				eq(syncBooks.bookId, id),
				eq(syncBooks.deleted, false),
				originalOnly ? eq(syncBooks.originUserId, userId) : undefined,
			),
		)
		.limit(1);
	return book?.sha256 ?? null;
}

async function isPageFile(exec: DbExecutor, userId: string, sha256: string): Promise<boolean> {
	const [book] = await exec
		.select({ id: syncBooks.bookId })
		.from(syncBooks)
		.where(
			and(
				eq(syncBooks.userId, userId),
				eq(syncBooks.sourceSha256, sha256),
				eq(syncBooks.deleted, false),
				eq(syncBooks.positionUnit, "page"),
			),
		)
		.limit(1);
	return Boolean(book);
}

function uploadOffer(row: OriginalRow): Response {
	const body: OriginalReserveResponse = {
		status: "upload",
		uploadId: row.id,
		partBytes: ORIGINAL_PART_BYTES,
		partCount: row.partSha256?.length ?? 0,
		expiresAt: row.expiresAt?.getTime() ?? 0,
	};
	return json(body);
}

function quotaExceeded(needed: number, usedBytes: number, quota: number): Response {
	const body: OriginalQuotaExceeded = {
		error: "Not enough sync space",
		code: CONTENT_QUOTA_EXCEEDED,
		needed,
		free: Math.max(0, quota - usedBytes),
		quota,
	};
	return json(body, 413);
}

const busy = () => json({ error: "Another upload of this file is open" }, 409);

const sameParts = (a: readonly string[] | null, b: readonly string[]) =>
	a !== null && a.length === b.length && a.every((hex, i) => hex === b[i]);

const dropRow = (id: string) => db.delete(syncOriginalFiles).where(eq(syncOriginalFiles.id, id));

/**
 * Deletes the row and clears its key at the store under the file's lock, so a
 * new reservation of the same file cannot start until its key is clean. Only
 * this one file waits on the store.
 */
async function dropAndDiscard(
	store: OriginalStore,
	row: Pick<OriginalRow, "id" | "userId" | "sha256">,
	stillDroppable = eq(syncOriginalFiles.id, row.id),
): Promise<boolean> {
	return db.transaction(async (tx) => {
		await lockOriginal(tx, row.userId, row.sha256);
		const [dropped] = await tx
			.delete(syncOriginalFiles)
			.where(and(stillDroppable, noLiveRemoval(new Date())))
			.returning();
		if (!dropped) return false;
		// A stored file that was freed must not outlive its row: a failed delete keeps the row for the next sweep.
		if (dropped.finishedAt) await store.remove(dropped.objectKey);
		else await discardInStore(store, dropped);
		return true;
	});
}

/**
 * Reserves the file's size against the account's quota, or answers `have`
 * when the account already stores it. The reservation is written under the
 * quota lock, so two devices never both pass the check with the same free
 * bytes; a file that does not fit is refused before the store is asked for
 * anything. The store is only called once the reservation is committed, so no
 * lock waits on it.
 */
export async function reserveOriginal(
	store: OriginalStore,
	userId: string,
	raw: unknown,
): Promise<Response> {
	const parsed = reserveBody.safeParse(raw);
	if (!parsed.success) return json({ error: "Invalid request" }, 400);
	const { sha256, bytes, parts, unasked = false } = parsed.data;
	// A friend's copy reads the friend's file under the friend's rules; keeping it here would outlive them.
	const ownSha256 = await liveBookSha256(db, userId, parsed.data.bookId, { originalOnly: true });
	if (ownSha256 !== sha256) return notFound();

	const stale: OriginalRow[] = [];
	const result = await db.transaction(async (tx): Promise<Response | OriginalRow> => {
		await lockOriginal(tx, userId, sha256);
		await lockContentQuota(tx, userId);
		const now = new Date();
		const [existing] = await tx
			.select()
			.from(syncOriginalFiles)
			.where(and(eq(syncOriginalFiles.userId, userId), eq(syncOriginalFiles.sha256, sha256)));
		if (existing && isBeingRemoved(existing, now)) return busy();
		const live =
			(existing?.state === "ready" && existing.removingSince === null) ||
			(existing?.expiresAt && existing.expiresAt > now);
		// Asking for a file the account got unasked keeps it for good.
		if (existing && live && existing.yields && !unasked) {
			await tx
				.update(syncOriginalFiles)
				.set({ yields: false })
				.where(eq(syncOriginalFiles.id, existing.id));
		}
		// A ready row with a stale claim lost its removal, maybe after the object went: upload it again.
		if (existing?.state === "ready" && existing.removingSince === null) {
			return json({ status: "have" } satisfies OriginalReserveResponse);
		}
		if (existing?.expiresAt && existing.expiresAt > now) {
			const resumable =
				existing.storeUploadId && existing.bytes === bytes && sameParts(existing.partSha256, parts);
			return resumable ? uploadOffer(existing) : busy();
		}
		if (existing) {
			await tx.delete(syncOriginalFiles).where(eq(syncOriginalFiles.id, existing.id));
			stale.push(existing);
		}

		const [{ open }] = await tx
			.select({ open: count() })
			.from(syncOriginalFiles)
			.where(and(eq(syncOriginalFiles.userId, userId), isLiveReservation(now)));
		if (open >= MAX_PENDING_ORIGINALS) {
			return json({ error: "Too many unfinished uploads" }, 429, { "Retry-After": "600" });
		}
		const quota = contentQuotaBytes();
		const yields = unasked && !(await isPageFile(tx, userId, sha256));
		// The lower tier never pushes another file out; anything the user asked for may.
		const usedBytes = yields
			? await contentUsage(tx, userId)
			: await usageMakingRoom(tx, userId, bytes, quota);
		if (usedBytes + bytes > quota) return quotaExceeded(bytes, usedBytes, quota);

		const [row] = await tx
			.insert(syncOriginalFiles)
			.values({
				userId,
				sha256,
				bytes,
				state: "pending",
				objectKey: originalKey(userId, sha256),
				partSha256: parts,
				yields,
				// JS Dates, written in UTC like every comparison against them.
				expiresAt: new Date(now.getTime() + RESERVATION_TTL_MS),
				createdAt: now,
			})
			.returning();
		return row;
	});
	for (const row of stale) await discardInStore(store, row);
	if (result instanceof Response) return result;

	let storeUploadId: string;
	try {
		storeUploadId = await store.createUpload(result.objectKey);
	} catch (error) {
		await dropRow(result.id);
		throw error;
	}
	const [opened] = await db
		.update(syncOriginalFiles)
		.set({ storeUploadId })
		.where(and(eq(syncOriginalFiles.id, result.id), isNull(syncOriginalFiles.storeUploadId)))
		.returning();
	if (!opened) {
		await store.abortUpload(result.objectKey, storeUploadId).catch(() => {});
		return busy();
	}
	return uploadOffer(opened);
}

const partsBody = z.object({
	uploadId: z.uuid(),
	from: z.number().int().min(1).max(ORIGINAL_MAX_PARTS),
});

/**
 * Up to `ORIGINAL_PART_WINDOW` signed part URLs from part `from`. Each URL
 * binds its part's length and SHA-256, so the store refuses any other bytes.
 * Renews the reservation.
 */
export async function originalPartUrls(
	store: OriginalStore,
	userId: string,
	raw: unknown,
): Promise<Response> {
	const parsed = partsBody.safeParse(raw);
	if (!parsed.success) return json({ error: "Invalid request" }, 400);
	const { uploadId, from } = parsed.data;

	const row = await db.transaction(async (tx) => {
		await lockContentQuota(tx, userId);
		const now = new Date();
		const [renewed] = await tx
			.update(syncOriginalFiles)
			.set({ expiresAt: new Date(now.getTime() + RESERVATION_TTL_MS) })
			.where(
				and(
					eq(syncOriginalFiles.id, uploadId),
					eq(syncOriginalFiles.userId, userId),
					isNotNull(syncOriginalFiles.storeUploadId),
					isLiveReservation(now),
				),
			)
			.returning();
		return renewed ?? null;
	});
	if (!row?.storeUploadId || !row.partSha256) return notFound();
	const partHexes = row.partSha256;
	if (from > partHexes.length) return json({ error: "No such part" }, 400);
	const storeUploadId = row.storeUploadId;

	const to = Math.min(partHexes.length, from + ORIGINAL_PART_WINDOW - 1);
	const body: OriginalPartsResponse = {
		parts: Array.from({ length: to - from + 1 }, (_, i) => {
			const partNumber = from + i;
			const signed = store.presignPart(
				row.objectKey,
				storeUploadId,
				partNumber,
				originalPartBytes(row.bytes, partNumber),
				sha256Base64(partHexes[partNumber - 1]),
				PART_URL_SECONDS,
			);
			return { partNumber, ...signed };
		}),
		expiresAt: row.expiresAt?.getTime() ?? 0,
	};
	return json(body);
}

/** The composite checksum S3 reports, with or without its `-<parts>` suffix. */
function matchesComposite(reported: string | null, partHexes: readonly string[]): boolean {
	if (!reported) return false;
	const expected = compositeSha256(partHexes);
	return reported === expected || `${reported}-${partHexes.length}` === expected;
}

type PartCheck = { missing: number[]; wrong: boolean; parts: StoredPart[] };

function checkParts(
	row: OriginalRow,
	partHexes: readonly string[],
	stored: StoredPart[],
): PartCheck {
	const byNumber = new Map(stored.map((part) => [part.partNumber, part]));
	const missing: number[] = [];
	let wrong = stored.some((part) => part.partNumber < 1 || part.partNumber > partHexes.length);
	const parts: StoredPart[] = [];
	partHexes.forEach((hex, i) => {
		const partNumber = i + 1;
		const part = byNumber.get(partNumber);
		if (!part) {
			missing.push(partNumber);
			return;
		}
		if (
			part.bytes !== originalPartBytes(row.bytes, partNumber) ||
			(part.sha256 !== null && part.sha256 !== sha256Base64(hex))
		) {
			wrong = true;
		}
		parts.push(part);
	});
	// A store that measured some parts but not others is not trusted to have measured any.
	if (parts.some((part) => part.sha256 === null) && parts.some((part) => part.sha256 !== null)) {
		wrong = true;
	}
	return { missing, wrong, parts };
}

type StoredObject = { bytes: number; sha256: string | null };

/** Without checksums the store measured (`checksums: "server"`, or a store that ignored the headers). */
const needsServerHash = (store: OriginalStore, object: StoredObject) =>
	!(store.checksums === "sha256" && object.sha256);

/**
 * Each server hash streams a whole file of up to the content quota through this server: per account,
 * at most this many an hour. A refused complete keeps the upload, and a later retry hashes it.
 */
export const SERVER_HASHES_PER_HOUR = 20;

/** Whether the stored object is the reserved file: its composite checksum, else every part hashed here. */
async function storedObjectMatches(
	store: OriginalStore,
	row: OriginalRow,
	object: StoredObject,
	partHexes: readonly string[],
): Promise<boolean> {
	if (object.bytes !== row.bytes) return false;
	if (!needsServerHash(store, object)) return matchesComposite(object.sha256, partHexes);
	const hashes = await store.hashParts(row.objectKey, ORIGINAL_PART_BYTES, row.bytes);
	return (
		hashes !== null &&
		hashes.length === partHexes.length &&
		hashes.every((hash, i) => hash === partHexes[i])
	);
}

/** Aborts the row's upload and removes its key; the key is the account's own, and no ready row shares it. */
async function discardInStore(store: OriginalStore, row: OriginalRow): Promise<void> {
	if (row.storeUploadId) await store.abortUpload(row.objectKey, row.storeUploadId).catch(() => {});
	await store.remove(row.objectKey).catch(() => {});
}

const completeBody = z.object({ uploadId: z.uuid() });

const mismatch = () => json({ error: "The upload does not match the book's file" }, 422);

/**
 * Finishes the upload from what the store itself measured: every part's
 * length and SHA-256 against the reservation, then the whole object's length
 * and composite checksum. The bytes never pass through this server, and no
 * transaction is open while the store is asked. A part or object that does
 * not match deletes the upload and frees the reservation. Safe to retry: an
 * upload the store already finished is checked and kept.
 */
export async function completeOriginal(
	store: OriginalStore,
	userId: string,
	raw: unknown,
): Promise<Response> {
	const parsed = completeBody.safeParse(raw);
	if (!parsed.success) return json({ error: "Invalid request" }, 400);
	const mine = and(
		eq(syncOriginalFiles.id, parsed.data.uploadId),
		eq(syncOriginalFiles.userId, userId),
		isNotNull(syncOriginalFiles.storeUploadId),
	);

	const now = new Date();
	const [row] = await db
		.update(syncOriginalFiles)
		.set({ completingSince: now })
		.where(
			and(
				mine,
				isLiveReservation(now),
				or(
					isNull(syncOriginalFiles.completingSince),
					lt(syncOriginalFiles.completingSince, new Date(now.getTime() - COMPLETE_CLAIM_MS)),
				),
			),
		)
		.returning();
	if (!row?.storeUploadId || !row.partSha256) {
		const [open] = await db
			.select({ id: syncOriginalFiles.id })
			.from(syncOriginalFiles)
			.where(and(mine, isLiveReservation()));
		return open ? json({ error: "This upload is being finished" }, 409) : notFound();
	}
	const partHexes = row.partSha256;
	const release = () =>
		db
			.update(syncOriginalFiles)
			.set({ completingSince: null })
			.where(and(eq(syncOriginalFiles.id, row.id), eq(syncOriginalFiles.completingSince, now)));
	// Only while this call still holds the claim: a call that took over a stale claim may have stored the file.
	const stillMine = and(
		eq(syncOriginalFiles.id, row.id),
		eq(syncOriginalFiles.state, "pending"),
		eq(syncOriginalFiles.completingSince, now),
	);
	const discard = async (response: Response) => {
		await dropAndDiscard(store, row, stillMine);
		return response;
	};

	try {
		const stored = await store.listParts(row.objectKey, row.storeUploadId);
		if (stored) {
			const check = checkParts(row, partHexes, stored);
			if (check.wrong) return await discard(mismatch());
			if (check.missing.length > 0) {
				await release();
				const body: OriginalIncomplete = {
					error: "Not every part has arrived",
					missingParts: check.missing,
				};
				return json(body, 409);
			}
			await store.completeUpload(row.objectKey, row.storeUploadId, check.parts);
		}
		// No upload left: an earlier call finished it at the store and lost the answer, or it is gone.
		const object = await store.head(row.objectKey);
		if (!object) return await discard(json({ error: "The upload is gone" }, 410));
		if (object.bytes === row.bytes && needsServerHash(store, object)) {
			const { ok, retryAfter } = checkLimit(`sync-originals-hash:${userId}`, {
				max: SERVER_HASHES_PER_HOUR,
				windowMs: 60 * 60_000,
			});
			if (!ok) {
				await release();
				return json(
					{ error: "Too many requests" },
					429,
					retryAfter ? { "Retry-After": String(retryAfter) } : {},
				);
			}
		}
		if (!(await storedObjectMatches(store, row, object, partHexes))) {
			return await discard(mismatch());
		}
	} catch (error) {
		await release().catch(() => {});
		throw error;
	}

	const ready = await db.transaction(async (tx) => {
		await lockContentQuota(tx, userId);
		const [kept] = await tx
			.update(syncOriginalFiles)
			.set({
				state: "ready",
				finishedAt: new Date(),
				expiresAt: null,
				completingSince: null,
				storeUploadId: null,
				partSha256: null,
			})
			.where(and(stillMine, isLiveReservation()))
			.returning({ id: syncOriginalFiles.id });
		return kept;
	});
	// Its space may already be someone else's: an expired reservation is never kept.
	if (!ready) return discard(json({ error: "The reservation expired" }, 410));
	return json({ status: "stored" } satisfies OriginalCompleteResponse);
}

/**
 * A short-lived URL for the file of one of the account's live books: its own
 * synced copy, else for a buddy-read copy the origin owner's (`originalReadableByCopy`).
 * 404 alike for missing and forbidden.
 */
export async function downloadOriginal(
	store: OriginalStore,
	userId: string,
	rawBookId: string | null,
): Promise<Response> {
	const parsed = bookId.safeParse(rawBookId);
	if (!parsed.success) return notFound();
	const sha256 = await liveBookSha256(db, userId, parsed.data);
	if (!sha256) return notFound();
	const [row] = await db
		.select()
		.from(syncOriginalFiles)
		.where(
			and(
				eq(syncOriginalFiles.userId, userId),
				eq(syncOriginalFiles.sha256, sha256),
				eq(syncOriginalFiles.state, "ready"),
			),
		);
	const readable = row ?? (await originalReadableByCopy(db, userId, parsed.data, new Date()));
	if (!readable) return notFound();
	const body: OriginalDownloadResponse = {
		url: store.presignGet(readable.objectKey, GET_URL_SECONDS),
		bytes: readable.bytes,
		sha256: readable.sha256,
	};
	return json(body);
}

/** Throws when the store does: the caller keeps the row, so the sweep tries again. */
async function removeFromStore(store: OriginalStore, row: OriginalRow): Promise<void> {
	if (row.storeUploadId) await store.abortUpload(row.objectKey, row.storeUploadId);
	await store.remove(row.objectKey);
}

const isBeingRemoved = (row: OriginalRow, now: Date) =>
	row.removingSince !== null && row.removingSince.getTime() > now.getTime() - REMOVE_CLAIM_MS;

const noLiveRemoval = (now: Date) =>
	or(
		isNull(syncOriginalFiles.removingSince),
		lt(syncOriginalFiles.removingSince, new Date(now.getTime() - REMOVE_CLAIM_MS)),
	);

/**
 * Claims the row under the file's lock while `stillRemovable` holds, asks the
 * store with no transaction open, then deletes the row. A store failure frees
 * the claim and keeps the row for the next try.
 */
async function removeWithObject(
	store: OriginalStore,
	row: Pick<OriginalRow, "id" | "userId" | "sha256">,
	stillRemovable = eq(syncOriginalFiles.id, row.id),
): Promise<boolean> {
	const now = new Date();
	const claimed = await db.transaction(async (tx) => {
		await lockOriginal(tx, row.userId, row.sha256);
		const [current] = await tx
			.update(syncOriginalFiles)
			.set({ removingSince: now })
			.where(and(stillRemovable, noLiveRemoval(now)))
			.returning();
		return current;
	});
	if (!claimed) return false;
	const stillClaimed = and(
		eq(syncOriginalFiles.id, claimed.id),
		eq(syncOriginalFiles.removingSince, now),
	);
	try {
		await removeFromStore(store, claimed);
	} catch (error) {
		await db
			.update(syncOriginalFiles)
			.set({ removingSince: null })
			.where(stillClaimed)
			.catch(() => {});
		throw error;
	}
	await db.delete(syncOriginalFiles).where(stillClaimed);
	return true;
}

/** What Cloud storage lists: the account's own stored files, largest first, and the quota as `contentUsage` has it. */
export async function listOriginals(userId: string): Promise<Response> {
	const files = await db
		.select({
			sha256: syncOriginalFiles.sha256,
			bytes: syncOriginalFiles.bytes,
			title: liveTitle,
			yields: sql<boolean>`${yieldsRoom}`,
		})
		.from(syncOriginalFiles)
		.where(
			and(eq(syncOriginalFiles.userId, userId), eq(syncOriginalFiles.state, "ready"), isReferenced),
		)
		.orderBy(desc(syncOriginalFiles.bytes), liveTitle, syncOriginalFiles.sha256);
	const body: OriginalListResponse = {
		usedBytes: await contentUsage(db, userId),
		quotaBytes: contentQuotaBytes(),
		originalBytes: await originalUsage(db, userId),
		textOriginalBytes: await textOriginalUsage(db, userId),
		files,
	};
	return json(body);
}

const removeBody = z.union([
	z.object({ sha256: sha256Hex, onlyPending: z.boolean().optional() }),
	z.object({ allTextBooks: z.literal(true) }),
]);

/**
 * Stop syncing one of the account's files, stored or still uploading. Books, positions and local files are untouched.
 * With `onlyPending`, a file that is already stored stays and the answer is 409 `{ stored: true }`: decided under
 * the file's lock, so an upload finishing meanwhile is never removed by a request meant for its reservation.
 * `{ allTextBooks: true }` removes every text book's original at once (Settings' Remove all).
 */
export async function removeOriginal(
	store: OriginalStore,
	userId: string,
	raw: unknown,
): Promise<Response> {
	const parsed = removeBody.safeParse(raw);
	if (!parsed.success) return json({ error: "Invalid request" }, 400);
	if ("allTextBooks" in parsed.data) {
		await db.transaction(async (tx) => {
			await lockContentQuota(tx, userId);
			await evictAllTextOriginals(tx, userId);
		});
		return new Response(null, { status: 204, headers: NO_STORE });
	}
	const [row] = await db
		.select({
			id: syncOriginalFiles.id,
			userId: syncOriginalFiles.userId,
			sha256: syncOriginalFiles.sha256,
		})
		.from(syncOriginalFiles)
		.where(
			and(eq(syncOriginalFiles.userId, userId), eq(syncOriginalFiles.sha256, parsed.data.sha256)),
		);
	if (!row) return notFound();
	const stillRemovable = parsed.data.onlyPending
		? and(eq(syncOriginalFiles.id, row.id), eq(syncOriginalFiles.state, "pending"))
		: eq(syncOriginalFiles.id, row.id);
	try {
		if (!(await removeWithObject(store, row, stillRemovable))) {
			if (parsed.data.onlyPending && (await isStored(row.id))) {
				return json({ error: "This file is stored", stored: true }, 409);
			}
			return json({ error: "This file is being removed" }, 409);
		}
	} catch (error) {
		console.error(`originals: removing ${row.id} failed`, error);
		return json({ error: "The file could not be removed. Try again." }, 502);
	}
	return new Response(null, { status: 204, headers: NO_STORE });
}

async function isStored(id: string): Promise<boolean> {
	const [current] = await db
		.select({ state: syncOriginalFiles.state })
		.from(syncOriginalFiles)
		.where(eq(syncOriginalFiles.id, id));
	return current?.state === "ready";
}

const SWEEP_BATCH = 500;

/** Removes the files no live book of their account has any more; a merged-away copy shares the kept book's fingerprint, so its file stays. */
export async function releaseUnreferencedOriginals(
	store: OriginalStore,
	userId?: string,
): Promise<void> {
	const unreferenced = not(isReferenced);
	const rows = await db
		.select({
			id: syncOriginalFiles.id,
			userId: syncOriginalFiles.userId,
			sha256: syncOriginalFiles.sha256,
		})
		.from(syncOriginalFiles)
		.where(
			and(userId === undefined ? undefined : eq(syncOriginalFiles.userId, userId), unreferenced),
		)
		.limit(SWEEP_BATCH);
	for (const row of rows) {
		try {
			await removeWithObject(store, row, and(eq(syncOriginalFiles.id, row.id), unreferenced));
		} catch (error) {
			console.error(`originals: releasing ${row.id} failed`, error);
		}
	}
}

const releasing = new Map<string, Promise<void>>();
const releaseAgain = new Set<string>();

/**
 * Starts removing the account's unreferenced files after a delete path commits,
 * without making the request wait on the store. Their space is free already
 * (`isReferenced`); what fails here, the sweep removes later. One pass per
 * account runs at a time; a call during it runs one more pass after it.
 */
export function releaseUnreferencedOriginalsOf(userId: string): void {
	if (releasing.has(userId)) {
		releaseAgain.add(userId);
		return;
	}
	const store = getOriginalStore();
	if (!store) return;
	const release = (async () => {
		try {
			do {
				releaseAgain.delete(userId);
				await releaseUnreferencedOriginals(store, userId);
			} while (releaseAgain.has(userId));
		} finally {
			// In the same tick as the last check, so a call after it starts a pass of its own.
			releasing.delete(userId);
			releaseAgain.delete(userId);
		}
	})().catch((error) => console.error("originals: release failed", error));
	releasing.set(userId, release);
}

export async function _settleOriginalReleasesForTests(): Promise<void> {
	await Promise.all(releasing.values());
}

/**
 * Drops expired reservations with their uploads and any object a lost complete
 * left (no URL signed for one is still valid), then every file no live book has.
 */
export async function sweepOriginals(store: OriginalStore, now = new Date()): Promise<void> {
	const expired = await db
		.select({
			id: syncOriginalFiles.id,
			userId: syncOriginalFiles.userId,
			sha256: syncOriginalFiles.sha256,
		})
		.from(syncOriginalFiles)
		.where(and(eq(syncOriginalFiles.state, "pending"), lt(syncOriginalFiles.expiresAt, now)))
		.limit(SWEEP_BATCH);
	for (const row of expired) {
		try {
			await dropAndDiscard(
				store,
				row,
				and(
					eq(syncOriginalFiles.id, row.id),
					eq(syncOriginalFiles.state, "pending"),
					lt(syncOriginalFiles.expiresAt, now),
				),
			);
		} catch (error) {
			console.error(`originals: sweeping ${row.id} failed`, error);
		}
	}
	await releaseUnreferencedOriginals(store);
}
