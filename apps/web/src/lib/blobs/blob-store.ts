import { presignUrl, type SigV4Credentials } from "./sigv4";

/**
 * The object store behind synced book images. Keys are server-chosen
 * (`uploads/<uuid>`, `blobs/<sha256>`); nothing here is listed or public.
 */
export type BlobStore = {
	/** A URL the client PUTs exactly `bytes` of `mime` to. */
	presignPut(key: string, mime: string, bytes: number, expiresSeconds: number): string;
	/** A URL the client GETs the object from, served as `mime`. */
	presignGet(key: string, mime: string, expiresSeconds: number): string;
	/** The object's bytes, or null when it is missing or larger than `maxBytes`. */
	read(key: string, maxBytes: number): Promise<{ bytes: Buffer } | { tooLarge: true } | null>;
	write(key: string, bytes: Buffer, mime: string): Promise<void>;
	/** Missing objects are not an error. */
	remove(key: string): Promise<void>;
};

export const uploadKey = (uploadId: string) => `uploads/${uploadId}`;
export const blobKey = (sha256: string) => `blobs/${sha256}`;

const SERVER_URL_SECONDS = 60;

export type R2Config = { accountId: string; bucket: string; credentials: SigV4Credentials };

export function r2ConfigFromEnv(): R2Config | null {
	const accountId = process.env.R2_ACCOUNT_ID;
	const accessKeyId = process.env.R2_ACCESS_KEY_ID;
	const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
	const bucket = process.env.R2_BUCKET;
	if (!accountId || !accessKeyId || !secretAccessKey || !bucket) return null;
	return { accountId, bucket, credentials: { accessKeyId, secretAccessKey } };
}

/** Reads a response body, giving up once it passes `maxBytes` instead of buffering the rest. */
async function readCapped(res: Response, maxBytes: number): Promise<Buffer | null> {
	const declared = Number(res.headers.get("content-length"));
	if (Number.isFinite(declared) && declared > maxBytes) {
		await res.body?.cancel();
		return null;
	}
	if (!res.body) return Buffer.alloc(0);
	const reader = res.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		total += value.byteLength;
		if (total > maxBytes) {
			await reader.cancel();
			return null;
		}
		chunks.push(value);
	}
	return Buffer.concat(chunks);
}

export function createR2Store(config: R2Config, fetchImpl: typeof fetch = fetch): BlobStore {
	const objectUrl = (key: string) =>
		new URL(`https://${config.accountId}.r2.cloudflarestorage.com/${config.bucket}/${key}`);
	const sign = (
		method: "GET" | "PUT" | "DELETE",
		key: string,
		expiresSeconds: number,
		extra: { signedHeaders?: Record<string, string>; query?: Record<string, string> } = {},
	) =>
		presignUrl({
			method,
			url: objectUrl(key),
			credentials: config.credentials,
			region: "auto",
			expiresSeconds,
			now: new Date(),
			...extra,
		});
	return {
		presignPut: (key, mime, bytes, expiresSeconds) =>
			sign("PUT", key, expiresSeconds, {
				signedHeaders: { "content-type": mime, "content-length": String(bytes) },
			}),
		presignGet: (key, mime, expiresSeconds) =>
			sign("GET", key, expiresSeconds, {
				query: {
					"response-content-type": mime,
					"response-content-disposition": "attachment",
					"response-cache-control": "private, no-store",
				},
			}),
		async read(key, maxBytes) {
			const res = await fetchImpl(sign("GET", key, SERVER_URL_SECONDS));
			if (res.status === 404) {
				await res.body?.cancel();
				return null;
			}
			if (!res.ok) {
				await res.body?.cancel();
				throw new Error(`blob store read failed (${res.status})`);
			}
			const bytes = await readCapped(res, maxBytes);
			return bytes ? { bytes } : { tooLarge: true };
		},
		async write(key, bytes, mime) {
			const res = await fetchImpl(
				sign("PUT", key, SERVER_URL_SECONDS, {
					signedHeaders: { "content-type": mime, "content-length": String(bytes.byteLength) },
				}),
				{
					method: "PUT",
					body: new Uint8Array(bytes),
					headers: { "content-type": mime },
				},
			);
			await res.body?.cancel();
			if (!res.ok) throw new Error(`blob store write failed (${res.status})`);
		},
		async remove(key) {
			const res = await fetchImpl(sign("DELETE", key, SERVER_URL_SECONDS), { method: "DELETE" });
			await res.body?.cancel();
			if (!res.ok && res.status !== 404) {
				throw new Error(`blob store delete failed (${res.status})`);
			}
		},
	};
}

let override: BlobStore | null | undefined;

/** Null when the store's env is not set: the server runs, and blob routes refuse. */
export function getBlobStore(): BlobStore | null {
	if (override !== undefined) return override;
	const config = r2ConfigFromEnv();
	return config ? createR2Store(config) : null;
}

/** Tests only: `undefined` goes back to the env. */
export function _setBlobStoreForTests(store: BlobStore | null | undefined): void {
	override = store;
}
