import { Preferences } from "@capacitor/preferences";
import { sniffImageType } from "@lesefluss/book-import/utils/image-analysis";
import {
	BLOB_STORE_NOT_CONFIGURED,
	type BlobFinalizeRequest,
	type BlobGetResponse,
	type BlobPrepareRequest,
	type BlobPrepareResponse,
	isSyncableBlob,
	SYNC_BLOB_MAX_BYTES,
} from "@lesefluss/core";
import { log } from "../../utils/log";
import { AuthedFetchError, authedFetch } from "../authed-fetch";
import { bookKeys } from "../db/hooks/query-keys";
import { queries } from "../db/queries";
import type { BookBlob } from "../db/schema";
import { hold, serialized } from "../originals/locks";
import { type OriginalsBackend as BlobBackend, sha256OfBytes } from "../originals/paths";
import { queryClient } from "../query-client";
import { getServerContentIds } from "./server-content-cache";
import { isSyncReady } from "./session";

/**
 * Images the signed-in account held on the server when last asked, with when.
 * Account-scoped: cleared with the account's state.
 */
const UPLOADED_KEY = "sync_uploaded_blobs";
/** Offered again after this: the server may have let an image go (cloud data cleared, a long-deleted book). */
const UPLOADED_RECHECK_MS = 24 * 60 * 60 * 1000;

let uploadedCache: Map<string, number> | null = null;

async function readTimestamps(key: string): Promise<Map<string, number>> {
	const { value } = await Preferences.get({ key });
	const shas = new Map<string, number>();
	try {
		const parsed: unknown = value ? JSON.parse(value) : {};
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
			for (const [sha, at] of Object.entries(parsed)) if (typeof at === "number") shas.set(sha, at);
		}
	} catch {
		// Unreadable: each image is offered again, and the server answers.
	}
	return shas;
}

async function uploadedShas(): Promise<Map<string, number>> {
	if (uploadedCache) return uploadedCache;
	uploadedCache = await readTimestamps(UPLOADED_KEY);
	return uploadedCache;
}

async function saveUploaded(shas: Map<string, number>): Promise<void> {
	uploadedCache = shas;
	await Preferences.set({ key: UPLOADED_KEY, value: JSON.stringify(Object.fromEntries(shas)) });
}

async function markUploaded(sha256: string): Promise<void> {
	const shas = await uploadedShas();
	shas.set(sha256, Date.now());
	await saveUploaded(shas);
}

export async function clearUploadedBlobs(): Promise<void> {
	uploadedCache = null;
	legacyRefusedCache = null;
	await Preferences.remove({ key: UPLOADED_KEY });
	await Preferences.remove({ key: LEGACY_REFUSED_KEY });
	refused.clear();
	missing.clear();
	storeMissing = false;
}

/** Refused this session (not placed by a synced book, unreadable, too large): not offered again until restart. */
const refused = new Set<string>();

/**
 * The server takes only images a synced book's markup places, so an image of
 * a book without markup is refused on every launch. Remembered across launches;
 * offered again once its book carries markup, or after a week.
 */
const LEGACY_REFUSED_KEY = "sync_refused_legacy_blobs";
const LEGACY_REFUSED_RECHECK_MS = 7 * 24 * 60 * 60 * 1000;

let legacyRefusedCache: Map<string, number> | null = null;

async function legacyRefusedShas(): Promise<Map<string, number>> {
	if (legacyRefusedCache) return legacyRefusedCache;
	legacyRefusedCache = await readTimestamps(LEGACY_REFUSED_KEY);
	return legacyRefusedCache;
}

async function saveLegacyRefused(shas: Map<string, number>): Promise<void> {
	legacyRefusedCache = shas;
	await Preferences.set({
		key: LEGACY_REFUSED_KEY,
		value: JSON.stringify(Object.fromEntries(shas)),
	});
}
/**
 * Not on the server, or not this account's to read, when last asked. Asked
 * again after a while: the device that imported the book may upload it later.
 */
const missing = new Map<string, number>();
const MISSING_RETRY_MS = 5 * 60 * 1000;

function isMissing(sha256: string): boolean {
	const since = missing.get(sha256);
	if (since === undefined) return false;
	if (Date.now() - since < MISSING_RETRY_MS) return true;
	missing.delete(sha256);
	return false;
}
/** The server has no image store: neither direction is tried again this session. */
let storeMissing = false;

type Outcome = "done" | "skip" | "stop";

function noteStoreMissing(err: unknown): boolean {
	if (
		err instanceof AuthedFetchError &&
		err.status === 503 &&
		(err.body as { code?: unknown } | null)?.code === BLOB_STORE_NOT_CONFIGURED
	) {
		storeMissing = true;
		return true;
	}
	return false;
}

async function uploadOne(store: BlobBackend, sha256: string): Promise<Outcome> {
	let bytes: ArrayBuffer;
	try {
		bytes = await store.read(sha256);
	} catch {
		return "skip";
	}
	// The type the bytes declare, which is what the server checks; an import's manifest may say otherwise.
	const sniffed = { mime: sniffImageType(new Uint8Array(bytes)) ?? "" };
	if (!isSyncableBlob(sniffed) || bytes.byteLength > SYNC_BLOB_MAX_BYTES) return "skip";
	const { mime } = sniffed;
	try {
		const prepared = await authedFetch("/api/sync/blobs/prepare", {
			method: "POST",
			body: JSON.stringify({ sha256, bytes: bytes.byteLength, mime } satisfies BlobPrepareRequest),
		});
		const offer = (await prepared.json()) as BlobPrepareResponse;
		if (offer.status === "have") return "done";
		const put = await fetch(offer.url, { method: "PUT", headers: offer.headers, body: bytes });
		if (!put.ok) {
			log.warn("sync", `image upload refused by the store (${put.status})`);
			return "stop";
		}
		await authedFetch("/api/sync/blobs/finalize", {
			method: "POST",
			body: JSON.stringify({ uploadId: offer.uploadId } satisfies BlobFinalizeRequest),
		});
		return "done";
	} catch (err) {
		if (noteStoreMissing(err)) return "stop";
		if (err instanceof AuthedFetchError && [400, 404, 422].includes(err.status)) return "skip";
		// 413 (the account's storage is full), 429, or offline: the book keeps syncing without these figures.
		log.warn("sync", "image upload stopped:", err);
		return "stop";
	}
}

/**
 * Send the server each image of a synced book it does not hold yet, one at a
 * time, after a push. Never throws: a figure that does not upload only stays
 * on this device.
 */
async function uploadBookBlobs(store: BlobBackend): Promise<void> {
	if (storeMissing || !(await isSyncReady())) return;
	const rows = await queries.getLiveBookBlobs();
	const uploaded = await uploadedShas();
	const recorded = new Set(rows.map((row) => row.sha256));
	const now = Date.now();
	const kept = new Map(
		[...uploaded].filter(([sha, at]) => recorded.has(sha) && now - at < UPLOADED_RECHECK_MS),
	);
	if (kept.size !== uploaded.size) await saveUploaded(kept);

	const synced = await getServerContentIds();
	const offered = rows.filter((row) => synced.has(row.bookId) && isSyncableBlob(row));
	const styled = new Set(offered.filter((row) => row.styled).map((row) => row.sha256));
	const legacyRefused = await legacyRefusedShas();
	const stillRefused = new Map(
		[...legacyRefused].filter(
			([sha, at]) => recorded.has(sha) && !styled.has(sha) && now - at < LEGACY_REFUSED_RECHECK_MS,
		),
	);
	if (stillRefused.size !== legacyRefused.size) await saveLegacyRefused(stillRefused);

	const todo = new Set(
		offered
			.map((row) => row.sha256)
			.filter((sha) => !kept.has(sha) && !refused.has(sha) && !stillRefused.has(sha)),
	);
	for (const sha256 of todo) {
		const outcome = await uploadOne(store, sha256);
		if (outcome === "stop") break;
		if (outcome === "skip") {
			refused.add(sha256);
			if (!styled.has(sha256)) {
				stillRefused.set(sha256, Date.now());
				await saveLegacyRefused(stillRefused);
			}
		} else await markUploaded(sha256);
	}
}

let uploading: Promise<void> | null = null;

export function scheduleBlobUpload(store: BlobBackend | null): void {
	if (!store || uploading) return;
	uploading = uploadBookBlobs(store)
		.catch((err) => log.warn("sync", "image upload failed:", err))
		.finally(() => {
			uploading = null;
		});
}

const downloads = new Map<string, Promise<{ row: BookBlob; bytes: ArrayBuffer } | null>>();

/**
 * An image a synced book places that this device does not have, fetched from
 * the server and recorded on the book. Null when there is nothing to fetch or
 * it fails: the figure is left out, the text is untouched.
 */
export function downloadBookBlob(
	bookId: string,
	sha256: string,
	store: BlobBackend,
): Promise<{ row: BookBlob; bytes: ArrayBuffer } | null> {
	const key = `${bookId}:${sha256}`;
	const running = downloads.get(key);
	if (running) return running;
	const download = fetchBlob(bookId, sha256, store)
		.catch((err) => {
			if (!noteStoreMissing(err)) {
				if (err instanceof AuthedFetchError && err.status === 404) missing.set(sha256, Date.now());
				else log.warn("sync", `image ${sha256} could not be fetched:`, err);
			}
			return null;
		})
		.finally(() => downloads.delete(key));
	downloads.set(key, download);
	return download;
}

async function fetchBlob(bookId: string, sha256: string, store: BlobBackend) {
	if (storeMissing || isMissing(sha256) || !(await isSyncReady())) return null;
	const res = await authedFetch(`/api/sync/blobs/${sha256}`);
	const meta = (await res.json()) as BlobGetResponse;
	const got = await fetch(meta.url);
	if (!got.ok) return null;
	const bytes = await got.arrayBuffer();
	if (bytes.byteLength > SYNC_BLOB_MAX_BYTES || (await sha256OfBytes(bytes)) !== sha256)
		return null;
	const row: BookBlob = {
		bookId,
		sha256,
		mime: meta.mime,
		width: meta.width,
		height: meta.height,
		isLineArt: false,
	};
	const done = hold(sha256);
	try {
		await serialized(sha256, async () => {
			if (!(await store.has(sha256))) await store.write(sha256, bytes);
		});
		if (!(await queries.addBookBlob(row))) return null;
	} finally {
		done();
	}
	await markUploaded(sha256);
	void queryClient.invalidateQueries({ queryKey: bookKeys.images(bookId) });
	return { row, bytes };
}
