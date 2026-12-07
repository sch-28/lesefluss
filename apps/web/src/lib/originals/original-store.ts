import { createHash } from "node:crypto";
import { storeConfigFromEnv } from "~/lib/blobs/blob-store";
import { presignUrl } from "~/lib/blobs/sigv4";
import { objectUrl, type S3Checksums, type S3Config } from "~/lib/storage/s3-config";

export type StoredPart = { partNumber: number; etag: string; bytes: number; sha256: string | null };

/**
 * The object store behind synced original files, as S3 multipart uploads with
 * SHA-256 checksums. Checksums are base64 of the binary digest, as S3 has them.
 * Keys are server-chosen (`originalKey`); nothing here is listed or public.
 */
export type OriginalStore = {
	/** `server`: parts go up without a checksum header, and `hashParts` is how a finished file is checked. */
	checksums: S3Checksums;
	createUpload(key: string): Promise<string>;
	/**
	 * A URL the client PUTs exactly `bytes` to; with `checksums: "sha256"` the store
	 * refuses bytes whose SHA-256 is not `sha256`.
	 */
	presignPart(
		key: string,
		uploadId: string,
		partNumber: number,
		bytes: number,
		sha256: string,
		expiresSeconds: number,
	): { url: string; headers: Record<string, string> };
	/** Null when the upload no longer exists. */
	listParts(key: string, uploadId: string): Promise<StoredPart[] | null>;
	completeUpload(key: string, uploadId: string, parts: StoredPart[]): Promise<void>;
	/** Missing uploads are not an error. */
	abortUpload(key: string, uploadId: string): Promise<void>;
	/** The stored object's length and its (composite) SHA-256 checksum, or null when missing. */
	head(key: string): Promise<{ bytes: number; sha256: string | null } | null>;
	/**
	 * Reads the stored object and returns the SHA-256 hex of each `partBytes` slice,
	 * or null when it is missing. Gives up (throws) past `maxBytes`.
	 */
	hashParts(key: string, partBytes: number, maxBytes: number): Promise<string[] | null>;
	/** Missing objects are not an error. */
	remove(key: string): Promise<void>;
	/** Served as an attachment of opaque bytes, never as a type the browser would render. */
	presignGet(key: string, expiresSeconds: number): string;
};

/** Per account, so one account removing its copy never touches another's, and no hash says who else holds a file. */
export const originalKey = (userId: string, sha256: string) =>
	`originals/${encodeURIComponent(userId)}/${sha256}`;

export const sha256Base64 = (hex: string) => Buffer.from(hex, "hex").toString("base64");

/** What S3 reports for a multipart object: the SHA-256 of the parts' digests, then `-<part count>`. */
export function compositeSha256(partHexes: readonly string[]): string {
	const digest = createHash("sha256")
		.update(Buffer.concat(partHexes.map((hex) => Buffer.from(hex, "hex"))))
		.digest("base64");
	return `${digest}-${partHexes.length}`;
}

const SERVER_URL_SECONDS = 60;
/** Store calls run while a request (and for a drop, one file's lock) waits on them. */
export const STORE_CALL_TIMEOUT_MS = 30_000;
/**
 * A hash read streams the whole file (within the content quota, 500 MB by default). With the list, complete
 * and head calls before it, a complete stays under service.ts's COMPLETE_CLAIM_MS, so no
 * second complete takes over while this one still reads.
 */
export const HASH_READ_TIMEOUT_MS = 2 * 60_000;
const LIST_PAGE = 1000;

function tagValues(xml: string, tag: string): string[] {
	return [...xml.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, "g"))].map((m) => m[1]);
}

const unescapeXml = (value: string) =>
	value
		.replace(/&quot;/g, '"')
		.replace(/&apos;/g, "'")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&amp;/g, "&");

const escapeXml = (value: string) =>
	value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

async function expectOk(res: Response, what: string, allow404 = false): Promise<string> {
	const text = await res.text();
	if (res.ok || (allow404 && res.status === 404)) return text;
	throw new Error(`original store ${what} failed (${res.status})`);
}

export function createS3OriginalStore(
	config: S3Config,
	baseFetch: typeof fetch = fetch,
): OriginalStore {
	const fetchImpl = (url: string, init: RequestInit = {}) =>
		baseFetch(url, { ...init, signal: AbortSignal.timeout(STORE_CALL_TIMEOUT_MS) });
	const withChecksums = config.checksums === "sha256";
	const sign = (
		method: "GET" | "HEAD" | "PUT" | "POST" | "DELETE",
		key: string,
		expiresSeconds: number,
		extra: { signedHeaders?: Record<string, string>; query?: Record<string, string> } = {},
	) =>
		presignUrl({
			method,
			url: objectUrl(config, key),
			credentials: config.credentials,
			region: config.region,
			expiresSeconds,
			now: new Date(),
			...extra,
		});

	return {
		checksums: config.checksums,
		async createUpload(key) {
			const headers: Record<string, string> = withChecksums
				? { "x-amz-checksum-algorithm": "SHA256" }
				: {};
			const res = await fetchImpl(
				sign("POST", key, SERVER_URL_SECONDS, { query: { uploads: "" }, signedHeaders: headers }),
				{ method: "POST", headers },
			);
			const [uploadId] = tagValues(await expectOk(res, "create upload"), "UploadId");
			if (!uploadId) throw new Error("original store create upload answered without an id");
			return unescapeXml(uploadId);
		},
		presignPart(key, uploadId, partNumber, bytes, sha256, expiresSeconds) {
			const headers: Record<string, string> = withChecksums
				? { "x-amz-checksum-sha256": sha256 }
				: {};
			return {
				url: sign("PUT", key, expiresSeconds, {
					query: { partNumber: String(partNumber), uploadId },
					signedHeaders: { ...headers, "content-length": String(bytes) },
				}),
				headers,
			};
		},
		async listParts(key, uploadId) {
			const parts: StoredPart[] = [];
			let marker = "0";
			for (;;) {
				const res = await fetchImpl(
					sign("GET", key, SERVER_URL_SECONDS, {
						query: { uploadId, "max-parts": String(LIST_PAGE), "part-number-marker": marker },
					}),
				);
				if (res.status === 404) {
					await res.body?.cancel();
					return null;
				}
				const xml = await expectOk(res, "list parts");
				for (const part of tagValues(xml, "Part")) {
					parts.push({
						partNumber: Number(tagValues(part, "PartNumber")[0]),
						etag: unescapeXml(tagValues(part, "ETag")[0] ?? ""),
						bytes: Number(tagValues(part, "Size")[0]),
						sha256: tagValues(part, "ChecksumSHA256")[0] ?? null,
					});
				}
				const next = tagValues(xml, "NextPartNumberMarker")[0];
				if (tagValues(xml, "IsTruncated")[0] !== "true" || !next) return parts;
				marker = next;
			}
		},
		async completeUpload(key, uploadId, parts) {
			const body = `<CompleteMultipartUpload>${parts
				.map(
					(p) =>
						`<Part><PartNumber>${p.partNumber}</PartNumber><ETag>${escapeXml(p.etag)}</ETag>${
							p.sha256 ? `<ChecksumSHA256>${escapeXml(p.sha256)}</ChecksumSHA256>` : ""
						}</Part>`,
				)
				.join("")}</CompleteMultipartUpload>`;
			const res = await fetchImpl(sign("POST", key, SERVER_URL_SECONDS, { query: { uploadId } }), {
				method: "POST",
				body,
				headers: { "content-type": "application/xml" },
			});
			// S3 can answer 200 with an <Error> body when the completion fails late.
			const xml = await expectOk(res, "complete upload");
			if (xml.includes("<Error>")) throw new Error("original store complete upload failed");
		},
		async abortUpload(key, uploadId) {
			const res = await fetchImpl(
				sign("DELETE", key, SERVER_URL_SECONDS, { query: { uploadId } }),
				{
					method: "DELETE",
				},
			);
			await expectOk(res, "abort upload", true);
		},
		async head(key) {
			const headers = { "x-amz-checksum-mode": "ENABLED" };
			const res = await fetchImpl(
				sign("HEAD", key, SERVER_URL_SECONDS, { signedHeaders: headers }),
				{
					method: "HEAD",
					headers,
				},
			);
			await res.body?.cancel();
			if (res.status === 404) return null;
			if (!res.ok) throw new Error(`original store head failed (${res.status})`);
			return {
				bytes: Number(res.headers.get("content-length")),
				sha256: res.headers.get("x-amz-checksum-sha256"),
			};
		},
		async hashParts(key, partBytes, maxBytes) {
			const res = await baseFetch(sign("GET", key, SERVER_URL_SECONDS), {
				signal: AbortSignal.timeout(HASH_READ_TIMEOUT_MS),
			});
			if (res.status === 404) {
				await res.body?.cancel();
				return null;
			}
			if (!res.ok || !res.body) {
				await res.body?.cancel();
				throw new Error(`original store read failed (${res.status})`);
			}
			return hashSlices(res.body, partBytes, maxBytes);
		},
		async remove(key) {
			const res = await fetchImpl(sign("DELETE", key, SERVER_URL_SECONDS), { method: "DELETE" });
			await expectOk(res, "delete", true);
		},
		presignGet: (key, expiresSeconds) =>
			sign("GET", key, expiresSeconds, {
				query: {
					"response-content-type": "application/octet-stream",
					"response-content-disposition": "attachment",
					"response-cache-control": "private, no-store",
				},
			}),
	};
}

/** The SHA-256 hex of each `partBytes` slice of a stream, the last one shorter. */
export async function hashSlices(
	body: ReadableStream<Uint8Array>,
	partBytes: number,
	maxBytes: number,
): Promise<string[]> {
	const hexes: string[] = [];
	const reader = body.getReader();
	let hash = createHash("sha256");
	let inPart = 0;
	let total = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		total += value.byteLength;
		if (total > maxBytes) {
			await reader.cancel();
			throw new Error("original store object is larger than expected");
		}
		let at = 0;
		while (at < value.byteLength) {
			const take = Math.min(partBytes - inPart, value.byteLength - at);
			hash.update(value.subarray(at, at + take));
			inPart += take;
			at += take;
			if (inPart === partBytes) {
				hexes.push(hash.digest("hex"));
				hash = createHash("sha256");
				inPart = 0;
			}
		}
	}
	if (inPart > 0 || hexes.length === 0) hexes.push(hash.digest("hex"));
	return hexes;
}

let override: OriginalStore | null | undefined;

/** Null when the store's env is not set: the server runs, and original routes refuse. */
export function getOriginalStore(): OriginalStore | null {
	if (override !== undefined) return override;
	const config = storeConfigFromEnv();
	return config ? createS3OriginalStore(config) : null;
}

/** Tests only: `undefined` goes back to the env. */
export function _setOriginalStoreForTests(store: OriginalStore | null | undefined): void {
	override = store;
}
