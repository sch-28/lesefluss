import { createHash } from "node:crypto";
import { sniffImageDimensions, sniffImageType } from "@lesefluss/book-import/utils/image-analysis";
import {
	BLOB_STORE_NOT_CONFIGURED,
	type BlobFinalizeResponse,
	type BlobGetResponse,
	type BlobPrepareResponse,
	SHA256_HEX,
	SYNC_BLOB_MAX_BYTES,
	SYNC_BLOB_MIMES,
	type SyncBlobMime,
} from "@lesefluss/core";
import { and, count, eq } from "drizzle-orm";
import { z } from "zod";
import { type DbExecutor, db } from "~/db";
import { syncBlobHolders, syncBlobs, syncBlobUploads } from "~/db/schema";
import {
	contentQuotaBytes,
	contentQuotaExceededResponse,
	lockContentQuota,
	usageMakingRoom,
} from "~/lib/content-quota";
import { checkLimit } from "~/lib/rate-limit";
import {
	isLiveUpload,
	liveUploadOf,
	lockBlob,
	PUT_URL_SECONDS,
	readableBlob,
	referencesBlob,
} from "./access";
import { type BlobStore, blobKey, getBlobStore, uploadKey } from "./blob-store";

const GET_URL_SECONDS = 5 * 60;
/** Enough for a device pushing one illustrated book, small enough that unfinished uploads cannot hoard quota. */
export const MAX_PENDING_UPLOADS = 64;

const NO_STORE = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
	Response.json(body, { status, headers: { ...NO_STORE, ...headers } });

const notFound = () => json({ error: "Not found" }, 404);

/** Rate limit and store presence, the same for every blob route. */
export function blobRouteGuard(
	userId: string,
	route: "prepare" | "finalize" | "get",
): { store: BlobStore } | { response: Response } {
	const { ok, retryAfter } = checkLimit(`sync-blobs-${route}:${userId}`, {
		max: route === "get" ? 600 : 240,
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
	const store = getBlobStore();
	if (!store) {
		return {
			response: json(
				{ error: "Image sync is not set up on this server", code: BLOB_STORE_NOT_CONFIGURED },
				503,
			),
		};
	}
	return { store };
}

const prepareBody = z.object({
	sha256: z.string().regex(SHA256_HEX),
	bytes: z.number().int().min(1).max(SYNC_BLOB_MAX_BYTES),
	mime: z.enum(SYNC_BLOB_MIMES),
});

function uploadOffer(store: BlobStore, upload: { id: string; mime: string; bytes: number }) {
	const body: BlobPrepareResponse = {
		status: "upload",
		uploadId: upload.id,
		url: store.presignPut(uploadKey(upload.id), upload.mime, upload.bytes, PUT_URL_SECONDS),
		headers: { "Content-Type": upload.mime },
	};
	return json(body);
}

/**
 * The first step of syncing one image: `have` when the account can already
 * read it, else a signed upload. Whether anyone else stored the same bytes is
 * never told: without having proven the bytes, the account uploads them.
 */
export async function prepareUpload(
	store: BlobStore,
	userId: string,
	raw: unknown,
): Promise<Response> {
	const parsed = prepareBody.safeParse(raw);
	if (!parsed.success) return json({ error: "Invalid request" }, 400);
	const { sha256, bytes, mime } = parsed.data;
	if (!(await referencesBlob(db, userId, sha256))) return notFound();
	if (await readableBlob(db, userId, sha256))
		return json({ status: "have" } satisfies BlobPrepareResponse);

	return db.transaction(async (tx) => {
		await lockContentQuota(tx, userId);
		const live = isLiveUpload();
		const [pending] = await tx
			.select()
			.from(syncBlobUploads)
			.where(
				and(
					eq(syncBlobUploads.userId, userId),
					eq(syncBlobUploads.sha256, sha256),
					eq(syncBlobUploads.bytes, bytes),
					eq(syncBlobUploads.mime, mime),
					live,
				),
			)
			.limit(1);
		if (pending) return uploadOffer(store, pending);

		const [{ open }] = await tx
			.select({ open: count() })
			.from(syncBlobUploads)
			.where(and(eq(syncBlobUploads.userId, userId), live));
		if (open >= MAX_PENDING_UPLOADS) {
			return json({ error: "Too many unfinished uploads" }, 429, { "Retry-After": "600" });
		}
		const quotaBytes = contentQuotaBytes();
		const usedBytes = await usageMakingRoom(tx, userId, bytes, quotaBytes);
		if (usedBytes + bytes > quotaBytes) {
			return contentQuotaExceededResponse({ usedBytes, quotaBytes });
		}
		const [upload] = await tx
			.insert(syncBlobUploads)
			// A JS Date, written in UTC like every comparison against it; the column default takes the connection's zone.
			.values({ userId, sha256, bytes, mime, createdAt: new Date() })
			.returning();
		return uploadOffer(store, upload);
	});
}

const finalizeBody = z.object({ uploadId: z.uuid() });

type Verified = { mime: SyncBlobMime; width: number; height: number };

// A few hundred KB of PNG can declare 20000 x 20000 px, which every device that
// shows the book would try to decode. Well above a 600 dpi A4 scan (35 MP).
export const SYNC_BLOB_MAX_PIXELS = 50_000_000;

function verify(
	bytes: Buffer,
	claim: { sha256: string; bytes: number; mime: string },
): Verified | null {
	if (bytes.byteLength !== claim.bytes) return null;
	if (createHash("sha256").update(bytes).digest("hex") !== claim.sha256) return null;
	const mime = sniffImageType(bytes);
	if (mime !== claim.mime || !(SYNC_BLOB_MIMES as readonly string[]).includes(mime)) return null;
	const size = sniffImageDimensions(bytes);
	if (!size || size.width * size.height > SYNC_BLOB_MAX_PIXELS) return null;
	return { mime: mime as SyncBlobMime, width: size.width, height: size.height };
}

/**
 * The second step: the server reads what was uploaded, and only bytes whose
 * own hash, length and type match the claim are stored, under the hash it
 * computed. The staging object goes either way, and again when the sweep
 * drops the closed upload.
 */
export async function finalizeUpload(
	store: BlobStore,
	userId: string,
	raw: unknown,
): Promise<Response> {
	const parsed = finalizeBody.safeParse(raw);
	if (!parsed.success) return json({ error: "Invalid request" }, 400);
	const upload = await liveUploadOf(db, userId, parsed.data.uploadId);
	if (!upload) return notFound();

	const staged = await store.read(uploadKey(upload.id), SYNC_BLOB_MAX_BYTES);
	if (!staged) return json({ error: "Nothing was uploaded" }, 409);
	const bytes = "bytes" in staged ? staged.bytes : null;
	const verified = bytes && verify(bytes, upload);
	if (!bytes || !verified) {
		await discardUpload(store, upload.id);
		return json({ error: "The upload does not match what was declared" }, 422);
	}

	await db.transaction(async (tx) => {
		await lockBlob(tx, upload.sha256);
		const [existing] = await tx
			.select({ sha256: syncBlobs.sha256 })
			.from(syncBlobs)
			.where(eq(syncBlobs.sha256, upload.sha256))
			.for("update");
		if (existing) {
			await tx
				.update(syncBlobs)
				.set({ unreferencedSince: null })
				.where(eq(syncBlobs.sha256, upload.sha256));
		} else {
			await store.write(blobKey(upload.sha256), bytes, verified.mime);
			await tx.insert(syncBlobs).values({
				sha256: upload.sha256,
				bytes: bytes.byteLength,
				...verified,
			});
		}
		await tx
			.insert(syncBlobHolders)
			.values({ userId, sha256: upload.sha256 })
			.onConflictDoNothing();
		await closeUpload(tx, upload.id);
	});
	await store.remove(uploadKey(upload.id)).catch(() => {});
	return json({ status: "stored" } satisfies BlobFinalizeResponse);
}

function closeUpload(exec: DbExecutor, uploadId: string) {
	return exec
		.update(syncBlobUploads)
		.set({ closedAt: new Date() })
		.where(eq(syncBlobUploads.id, uploadId));
}

async function discardUpload(store: BlobStore, uploadId: string): Promise<void> {
	await closeUpload(db, uploadId);
	await store.remove(uploadKey(uploadId)).catch(() => {});
}

/** A short-lived URL for an image the account may read; 404 alike for missing and forbidden. */
export async function getBlob(store: BlobStore, userId: string, sha256: string): Promise<Response> {
	if (!SHA256_HEX.test(sha256)) return notFound();
	const blob = await readableBlob(db, userId, sha256);
	if (!blob) return notFound();
	const body: BlobGetResponse = {
		url: store.presignGet(blobKey(blob.sha256), blob.mime, GET_URL_SECONDS),
		mime: blob.mime as SyncBlobMime,
		bytes: blob.bytes,
		width: blob.width,
		height: blob.height,
	};
	return json(body);
}
