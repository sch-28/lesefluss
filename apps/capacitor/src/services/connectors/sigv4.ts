const encoder = new TextEncoder();

export const EMPTY_PAYLOAD_SHA256 =
	"e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

function hex(buffer: ArrayBuffer): string {
	return Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function sha256Hex(text: string): Promise<string> {
	return hex(await crypto.subtle.digest("SHA-256", encoder.encode(text)));
}

async function hmac(key: BufferSource, data: string): Promise<ArrayBuffer> {
	const cryptoKey = await crypto.subtle.importKey(
		"raw",
		key,
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	return crypto.subtle.sign("HMAC", cryptoKey, encoder.encode(data));
}

/** RFC 3986 encoding, as SigV4 wants it: only A-Z a-z 0-9 - _ . ~ stay as they are. */
export function uriEncode(text: string): string {
	return encodeURIComponent(text).replace(
		/[!'()*]/g,
		(c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
	);
}

/** The query in SigV4's canonical order, so the URL sent is the one signed. */
export function canonicalQuery(params: Record<string, string>): string {
	return Object.entries(params)
		.map(([k, v]) => [uriEncode(k), uriEncode(v)] as const)
		.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
		.map(([k, v]) => `${k}=${v}`)
		.join("&");
}

function canonicalPath(pathname: string): string {
	return pathname
		.split("/")
		.map((segment) => uriEncode(decodeURIComponent(segment)))
		.join("/");
}

function amzDate(now: Date): string {
	return now
		.toISOString()
		.replace(/[-:]/g, "")
		.replace(/\.\d{3}/, "");
}

export type SigV4Credentials = {
	accessKeyId: string;
	secretAccessKey: string;
	region: string;
	service: string;
};

/**
 * AWS Signature Version 4 for a request without a body. Returns the headers
 * to send: the given ones plus `x-amz-date` and `authorization`. The URL's
 * query must already be in `canonicalQuery` order.
 */
export async function signV4(
	method: string,
	url: string,
	headers: Record<string, string>,
	credentials: SigV4Credentials,
	now: Date,
	payloadHash = EMPTY_PAYLOAD_SHA256,
): Promise<Record<string, string>> {
	const parsed = new URL(url);
	const stamp = amzDate(now);
	const day = stamp.slice(0, 8);
	const all: Record<string, string> = { ...headers, "x-amz-date": stamp };
	const canonical = Object.entries({ host: parsed.host, ...all })
		.map(([k, v]) => [k.toLowerCase(), v.trim().replace(/\s+/g, " ")] as const)
		.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
	const signedHeaders = canonical.map(([k]) => k).join(";");
	const canonicalRequest = [
		method,
		canonicalPath(parsed.pathname),
		parsed.search.slice(1),
		...canonical.map(([k, v]) => `${k}:${v}`),
		"",
		signedHeaders,
		payloadHash,
	].join("\n");
	const scope = `${day}/${credentials.region}/${credentials.service}/aws4_request`;
	const stringToSign = ["AWS4-HMAC-SHA256", stamp, scope, await sha256Hex(canonicalRequest)].join(
		"\n",
	);
	const kDate = await hmac(encoder.encode(`AWS4${credentials.secretAccessKey}`), day);
	const kRegion = await hmac(kDate, credentials.region);
	const kService = await hmac(kRegion, credentials.service);
	const kSigning = await hmac(kService, "aws4_request");
	const signature = hex(await hmac(kSigning, stringToSign));
	return {
		...all,
		authorization: `AWS4-HMAC-SHA256 Credential=${credentials.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
	};
}
