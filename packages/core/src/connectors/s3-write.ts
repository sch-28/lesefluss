import { z } from "zod";
import { isS3PathStyle } from "./address";
import { normalizePrefix, type S3Config } from "./config";
import { canonicalQuery, EMPTY_PAYLOAD_SHA256, signV4, uriEncode } from "./sigv4";

/** The most bytes one stored object or one part of a multipart upload may carry. */
export const MAX_WRITE_BYTES = 64 * 1024 * 1024;

/** S3's own limits: a key of at most 1024 bytes, parts numbered 1 to 10000. */
const MAX_KEY_BYTES = 1024;
const MAX_PART_NUMBER = 10_000;

/** What the write-access test stores under a connection's folder and removes again. */
export const WRITE_TEST_NAME = ".lesefluss-write-test";

const size = z.number().int().min(0).max(MAX_WRITE_BYTES);
const key = z.string().min(1).max(MAX_KEY_BYTES);
const uploadId = z.string().min(1).max(1024);
const partNumber = z.number().int().min(1).max(MAX_PART_NUMBER);
// An ETag goes into the Complete request's XML, so it may hold no markup.
const etag = z
	.string()
	.min(1)
	.max(256)
	.regex(/^[^<>&]*$/);
/** Store only where no object is yet: two moves that picked the same free name never overwrite each other. */
const ifNoneMatch = z.literal(true).optional();

/**
 * The only writes Lesefluss sends to a connection (LESE-397.1): store one
 * object, the multipart trio for a big one plus its abort, and remove one.
 * `key` is the object's full key; every op is checked to lie under the
 * connection's folder before its request is built.
 */
export const S3WriteOpSchema = z.discriminatedUnion("op", [
	z.object({ op: z.literal("putObject"), key, size, ifNoneMatch }).strict(),
	z.object({ op: z.literal("createMultipartUpload"), key }).strict(),
	z.object({ op: z.literal("uploadPart"), key, uploadId, partNumber, size }).strict(),
	z
		.object({
			op: z.literal("completeMultipartUpload"),
			key,
			uploadId,
			parts: z.array(z.object({ partNumber, etag }).strict()).min(1).max(MAX_PART_NUMBER),
			ifNoneMatch,
		})
		.strict(),
	z.object({ op: z.literal("abortMultipartUpload"), key, uploadId }).strict(),
	z.object({ op: z.literal("deleteObject"), key }).strict(),
]);

export type S3WriteOp = z.infer<typeof S3WriteOpSchema>;

/** A built write: the body is the op's own XML, or `bodySize` bytes the caller sends. */
export type S3WriteRequest = {
	method: "PUT" | "POST" | "DELETE";
	url: string;
	headers: Record<string, string>;
	bodyText: string | null;
	bodySize: number;
};

// The bucket goes into the URL as it is, so it may hold no "/" or other path syntax.
const BUCKET_NAME = /^[A-Za-z0-9._-]+$/;

const UNSIGNED_PAYLOAD = "UNSIGNED-PAYLOAD";

// A control character or a backslash in a key is never a file name Lesefluss writes.
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching them is the point
const UNSAFE_KEY_CHAR = /[\u0000-\u001f\u007f\\]/;

/**
 * Whether `key` names an object inside the connection's folder: under the
 * prefix, never the folder itself, no empty, "." or ".." segment (a URL would
 * resolve those), no control characters.
 */
export function isKeyInsideFolder(key: string, prefix: string): boolean {
	const root = normalizePrefix(prefix);
	if (!key.startsWith(root) || key.length <= root.length) return false;
	if (new TextEncoder().encode(key).byteLength > MAX_KEY_BYTES) return false;
	if (UNSAFE_KEY_CHAR.test(key)) return false;
	// The whole key, folder too: a URL resolves a dot segment out of the folder or the bucket.
	if (key.split("/").some((segment) => segment === "." || segment === "..")) return false;
	return key
		.slice(root.length)
		.split("/")
		.every((segment) => segment !== "");
}

/** Parses an op from anywhere outside this module; null when it is not one Lesefluss sends. */
export function parseS3WriteOp(raw: unknown, prefix: string): S3WriteOp | null {
	const parsed = S3WriteOpSchema.safeParse(raw);
	if (!parsed.success || !isKeyInsideFolder(parsed.data.key, prefix)) return null;
	if (parsed.data.op === "completeMultipartUpload") {
		const numbers = parsed.data.parts.map((p) => p.partNumber);
		if (numbers.some((n, i) => i > 0 && n <= numbers[i - 1])) return null;
	}
	return parsed.data;
}

function objectUrl(config: S3Config, objectKey: string, query: Record<string, string>): string {
	const endpoint = new URL(config.endpoint.trim());
	const path = objectKey.split("/").map(uriEncode).join("/");
	const base = isS3PathStyle(config)
		? `${endpoint.protocol}//${endpoint.host}/${config.bucket}/${path}`
		: `${endpoint.protocol}//${config.bucket}.${endpoint.host}/${path}`;
	const search = canonicalQuery(query);
	return search ? `${base}?${search}` : base;
}

function completeXml(parts: { partNumber: number; etag: string }[]): string {
	const items = parts
		.map((p) => `<Part><PartNumber>${p.partNumber}</PartNumber><ETag>${p.etag}</ETag></Part>`)
		.join("");
	return `<CompleteMultipartUpload xmlns="http://s3.amazonaws.com/doc/2006-03-01/">${items}</CompleteMultipartUpload>`;
}

async function sha256Hex(text: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
	return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * The unsigned request for an op, built from the connection's own endpoint
 * and bucket. Throws when the op is not one Lesefluss sends or its key lies
 * outside the connection's folder, so nothing is built for such an op.
 */
export async function s3WriteRequest(config: S3Config, raw: unknown): Promise<S3WriteRequest> {
	const op = parseS3WriteOp(raw, config.prefix);
	if (!op || !BUCKET_NAME.test(config.bucket) || /^\.+$/.test(config.bucket))
		throw new Error("E_CONNECTOR_REFUSED");
	const onlyIfNew: Record<string, string> =
		"ifNoneMatch" in op && op.ifNoneMatch ? { "if-none-match": "*" } : {};
	const bytes = (method: "PUT", query: Record<string, string>, bodySize: number) => ({
		method,
		url: objectUrl(config, op.key, query),
		headers: { "x-amz-content-sha256": UNSIGNED_PAYLOAD, ...onlyIfNew },
		bodyText: null,
		bodySize,
	});
	const empty = (method: "POST" | "DELETE", query: Record<string, string>) => ({
		method,
		url: objectUrl(config, op.key, query),
		headers: { "x-amz-content-sha256": EMPTY_PAYLOAD_SHA256 },
		bodyText: null,
		bodySize: 0,
	});
	switch (op.op) {
		case "putObject":
			return bytes("PUT", {}, op.size);
		case "uploadPart":
			return bytes("PUT", { partNumber: String(op.partNumber), uploadId: op.uploadId }, op.size);
		case "createMultipartUpload":
			return empty("POST", { uploads: "" });
		case "abortMultipartUpload":
			return empty("DELETE", { uploadId: op.uploadId });
		case "deleteObject":
			return empty("DELETE", {});
		case "completeMultipartUpload": {
			const bodyText = completeXml(op.parts);
			return {
				method: "POST",
				url: objectUrl(config, op.key, { uploadId: op.uploadId }),
				headers: {
					"content-type": "application/xml",
					"x-amz-content-sha256": await sha256Hex(bodyText),
					...onlyIfNew,
				},
				bodyText,
				bodySize: new TextEncoder().encode(bodyText).byteLength,
			};
		}
	}
}

/** The request's headers with `x-amz-date` and `authorization` added, signed with the connection's keys. */
export function signS3Write(
	config: S3Config,
	request: S3WriteRequest,
	now: Date,
): Promise<Record<string, string>> {
	return signV4(
		request.method,
		request.url,
		request.headers,
		{
			accessKeyId: config.accessKeyId.trim(),
			secretAccessKey: config.secretAccessKey,
			region: config.region,
			service: "s3",
		},
		now,
		request.headers["x-amz-content-sha256"],
	);
}

/** The key the write-access test uses: directly in the connection's folder. */
export function writeTestKey(prefix: string): string {
	return `${normalizePrefix(prefix)}${WRITE_TEST_NAME}`;
}
