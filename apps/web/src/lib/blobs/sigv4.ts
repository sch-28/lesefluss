import { createHash, createHmac } from "node:crypto";

export type SigV4Credentials = { accessKeyId: string; secretAccessKey: string };

export type PresignInput = {
	method: "GET" | "HEAD" | "PUT" | "POST" | "DELETE";
	/** The object's URL, path-style (`https://<host>/<bucket>/<key>`) or virtual-hosted (`https://<bucket>.<host>/<key>`). */
	url: URL;
	credentials: SigV4Credentials;
	region: string;
	expiresSeconds: number;
	now: Date;
	/** Headers the request must send with exactly these values; `host` is always signed. */
	signedHeaders?: Record<string, string>;
	/** Extra query parameters covered by the signature, such as `response-content-type`. */
	query?: Record<string, string>;
};

const sha256Hex = (value: string) => createHash("sha256").update(value).digest("hex");
const hmac = (key: Buffer | string, value: string) =>
	createHmac("sha256", key).update(value).digest();

/** RFC 3986 as SigV4 wants it: everything but unreserved characters escaped. */
function uriEncode(value: string): string {
	return encodeURIComponent(value).replace(
		/[!'()*]/g,
		(c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
	);
}

function amzDate(now: Date): { stamp: string; day: string } {
	const stamp = now
		.toISOString()
		.replace(/[-:]/g, "")
		.replace(/\.\d{3}/, "");
	return { stamp, day: stamp.slice(0, 8) };
}

/**
 * An AWS Signature Version 4 query-string presigned URL (S3, UNSIGNED-PAYLOAD),
 * as AWS, R2 and Hetzner accept it. Hand-rolled to keep the AWS SDK out of the server.
 */
export function presignUrl(input: PresignInput): string {
	const { stamp, day } = amzDate(input.now);
	const scope = `${day}/${input.region}/s3/aws4_request`;
	const headers: Record<string, string> = { host: input.url.host };
	for (const [name, value] of Object.entries(input.signedHeaders ?? {})) {
		headers[name.toLowerCase()] = value.trim();
	}
	const headerNames = Object.keys(headers).sort();
	const params: Record<string, string> = {
		...input.query,
		"X-Amz-Algorithm": "AWS4-HMAC-SHA256",
		"X-Amz-Credential": `${input.credentials.accessKeyId}/${scope}`,
		"X-Amz-Date": stamp,
		"X-Amz-Expires": String(input.expiresSeconds),
		"X-Amz-SignedHeaders": headerNames.join(";"),
	};
	const canonicalQuery = Object.keys(params)
		.sort()
		.map((k) => `${uriEncode(k)}=${uriEncode(params[k])}`)
		.join("&");
	const canonicalPath = input.url.pathname
		.split("/")
		.map((segment) => uriEncode(decodeURIComponent(segment)))
		.join("/");
	const canonicalRequest = [
		input.method,
		canonicalPath,
		canonicalQuery,
		headerNames.map((name) => `${name}:${headers[name]}\n`).join(""),
		headerNames.join(";"),
		"UNSIGNED-PAYLOAD",
	].join("\n");
	const stringToSign = ["AWS4-HMAC-SHA256", stamp, scope, sha256Hex(canonicalRequest)].join("\n");
	const signingKey = hmac(
		hmac(hmac(hmac(`AWS4${input.credentials.secretAccessKey}`, day), input.region), "s3"),
		"aws4_request",
	);
	const signature = createHmac("sha256", signingKey).update(stringToSign).digest("hex");
	return `${input.url.origin}${canonicalPath}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}
