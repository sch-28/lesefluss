import { BlockList, isIP } from "node:net";
import {
	type SerialPost,
	serialFetchUrl,
	serialPostAllowed,
} from "../../../../packages/core/src/serial-fetch";
import type { SerialFetchCall, SerialFetchResult } from "../shared/ipc-contract";

export const E_SERIAL_REFUSED = "E_SERIAL_REFUSED";
export const E_SERIAL_NETWORK = "E_SERIAL_NETWORK";
export const E_SERIAL_TOO_LARGE = "E_SERIAL_TOO_LARGE";
export const E_SERIAL_UNSUPPORTED = "E_SERIAL_UNSUPPORTED";
export const E_SERIAL_BUSY = "E_SERIAL_BUSY";

const MAX_PAGE_BYTES = 5 * 1024 * 1024;
/** An error page is only read to tell a Cloudflare block from another error. */
const MAX_ERROR_PAGE_BYTES = 256 * 1024;
const MAX_URL_LENGTH = 4096;
const MAX_POST_BYTES = 1024;
const MAX_CONTENT_TYPE_LENGTH = 128;
/** Twice the catalog proxy's 10 s: a home line is slower than the server's. */
const TIMEOUT_MS = 20_000;
const MAX_REDIRECTS = 5;
/** The scrapers pace their own requests; more at once is a runaway page. */
const MAX_IN_FLIGHT = 16;

const PAGE_TYPES = /^(text\/html|application\/xhtml\+xml|application\/json)\b/i;

// After apps/catalog/src/lib/safe-fetch.ts, but ::ffff:0:0/96 here is IPv4-mapped (any mapped address is refused).
// Two lists: one BlockList matches an IPv4 address against IPv4-mapped IPv6 ranges too.
const blockedV4 = new BlockList();
const blockedV6 = new BlockList();
for (const [net, prefix] of [
	["0.0.0.0", 8],
	["10.0.0.0", 8],
	["100.64.0.0", 10],
	["127.0.0.0", 8],
	["169.254.0.0", 16],
	["172.16.0.0", 12],
	["192.0.0.0", 24],
	["192.0.2.0", 24],
	["192.168.0.0", 16],
	["198.18.0.0", 15],
	["198.51.100.0", 24],
	["203.0.113.0", 24],
	["224.0.0.0", 3],
] as const) {
	blockedV4.addSubnet(net, prefix, "ipv4");
}
for (const [net, prefix] of [
	["::", 96],
	["::ffff:0:0", 96],
	["64:ff9b::", 96],
	["64:ff9b:1::", 48],
	["100::", 64],
	["2001::", 32],
	["2001:db8::", 32],
	["2002::", 16],
	["fc00::", 7],
	["fe80::", 10],
	["fec0::", 10],
	["ff00::", 8],
] as const) {
	blockedV6.addSubnet(net, prefix, "ipv6");
}

/** Loopback, private, link-local and the like: no scraper provider lives there. */
export function isPrivateAddress(address: string): boolean {
	const family = isIP(address);
	if (family === 4) return blockedV4.check(address, "ipv4");
	if (family === 6) return blockedV6.check(address, "ipv6");
	return true;
}

export type SerialAnswer =
	| { kind: "redirect"; status: number; method: string; location: string }
	| {
			kind: "response";
			status: number;
			contentType: string | null;
			contentLength: string | null;
			body: AsyncIterable<Uint8Array>;
	  };

export type SerialRequest = (init: {
	url: string;
	method: "GET" | "POST";
	headers: Record<string, string>;
	body?: string;
	signal: AbortSignal;
}) => Promise<SerialAnswer>;

export type SerialFetchDeps = {
	/** One request without following redirects; Chromium's stack in the app (`serial-fetch-host.ts`). */
	request: SerialRequest;
	/** Every address the host resolves to. */
	lookup(hostname: string): Promise<string[]>;
	userAgent: string;
};

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
	!!value && typeof value === "object" && !Array.isArray(value);

export function parseSerialFetch(value: unknown): SerialFetchCall | null {
	if (!isPlainObject(value)) return null;
	const { url, method, body, contentType } = value;
	if (typeof url !== "string" || url.length > MAX_URL_LENGTH) return null;
	if (method === "GET")
		return body === undefined && contentType === undefined ? { url, method } : null;
	if (method !== "POST") return null;
	if (typeof body !== "string" || new TextEncoder().encode(body).byteLength > MAX_POST_BYTES)
		return null;
	if (typeof contentType !== "string" || contentType.length > MAX_CONTENT_TYPE_LENGTH) return null;
	return { url, method, body, contentType };
}

/**
 * The browser's user agent without Electron's and the app's own tokens: a site
 * that blocks bots reads the rest as Chrome, which the request's TLS is too.
 */
export function chromeUserAgent(fallback: string): string {
	return fallback.replace(/ (?!(?:AppleWebKit|Chrome|Safari)\/)[^\s/()]+\/\S+/g, "");
}

function headersFor(userAgent: string, post: SerialPost | null): Record<string, string> {
	const headers: Record<string, string> = {
		"User-Agent": userAgent,
		Accept: post ? "*/*" : "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
		"Accept-Language": "en-US,en;q=0.5",
	};
	if (post) headers["Content-Type"] = post.contentType;
	return headers;
}

function decode(bytes: Uint8Array, contentType: string | null): string {
	const charset =
		contentType
			?.match(/charset=([^;]+)/i)?.[1]
			?.trim()
			.toLowerCase() ?? "utf-8";
	try {
		return new TextDecoder(charset).decode(bytes);
	} catch {
		return new TextDecoder().decode(bytes);
	}
}

async function readCapped(
	body: AsyncIterable<Uint8Array>,
	limit: number,
	tooLarge: boolean,
): Promise<Uint8Array> {
	const parts: Uint8Array[] = [];
	let size = 0;
	for await (const part of body) {
		parts.push(part);
		size += part.byteLength;
		if (size > limit) {
			if (tooLarge) throw new Error(E_SERIAL_TOO_LARGE);
			break;
		}
	}
	const whole = new Uint8Array(size);
	let at = 0;
	for (const part of parts) {
		whole.set(part, at);
		at += part.byteLength;
	}
	return whole.subarray(0, Math.min(size, limit));
}

function rejectOnAbort(signal: AbortSignal): Promise<never> {
	return new Promise((_, reject) => {
		const fail = () => reject(new Error(E_SERIAL_NETWORK));
		if (signal.aborted) fail();
		else signal.addEventListener("abort", fail, { once: true });
	});
}

/**
 * The scrapers' requests on the desktop (LESE-357), from the user's own line
 * instead of the catalog proxy. Not an open proxy: only the providers' hosts
 * (`serialFetchUrl`), each hop of a redirect checked again, names that resolve
 * to a private address refused, one POST form, size and time caps. Errors are
 * bare codes.
 */
export function createSerialFetch({ request, lookup, userAgent }: SerialFetchDeps) {
	let inFlight = 0;

	async function refusePrivateName(hostname: string, signal: AbortSignal) {
		let addresses: string[];
		try {
			addresses = await Promise.race([lookup(hostname), rejectOnAbort(signal)]);
		} catch {
			throw new Error(E_SERIAL_NETWORK);
		}
		if (addresses.length === 0) throw new Error(E_SERIAL_NETWORK);
		if (addresses.some(isPrivateAddress)) throw new Error(E_SERIAL_REFUSED);
	}

	async function run(call: SerialFetchCall, signal: AbortSignal): Promise<SerialFetchResult> {
		let url = serialFetchUrl(call.url);
		if (!url) throw new Error(E_SERIAL_REFUSED);
		let method = call.method;
		let post: SerialPost | null = null;
		if (method === "POST") {
			post = serialPostAllowed(url, call.body, call.contentType);
			if (!post) throw new Error(E_SERIAL_REFUSED);
		}
		for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
			await refusePrivateName(url.hostname, signal);
			let answer: SerialAnswer;
			try {
				answer = await request({
					url: url.href,
					method,
					headers: headersFor(userAgent, post),
					body: post?.body,
					signal,
				});
			} catch {
				throw new Error(E_SERIAL_NETWORK);
			}
			if (answer.kind === "redirect") {
				let next: URL | null = null;
				try {
					next = serialFetchUrl(new URL(answer.location, url).href);
				} catch {}
				if (!next) throw new Error(E_SERIAL_REFUSED);
				if (answer.method === "POST" && post) {
					post = serialPostAllowed(next, post.body, post.contentType);
					if (!post) throw new Error(E_SERIAL_REFUSED);
				} else {
					method = "GET";
					post = null;
				}
				url = next;
				continue;
			}
			const ok = answer.status >= 200 && answer.status < 300;
			if (ok && !PAGE_TYPES.test(answer.contentType ?? "")) throw new Error(E_SERIAL_UNSUPPORTED);
			const declared = Number(answer.contentLength);
			if (ok && answer.contentLength && declared > MAX_PAGE_BYTES)
				throw new Error(E_SERIAL_TOO_LARGE);
			let bytes: Uint8Array;
			try {
				bytes = await readCapped(answer.body, ok ? MAX_PAGE_BYTES : MAX_ERROR_PAGE_BYTES, ok);
			} catch (err) {
				if (err instanceof Error && err.message === E_SERIAL_TOO_LARGE) throw err;
				throw new Error(E_SERIAL_NETWORK);
			}
			return { status: answer.status, html: decode(bytes, answer.contentType) };
		}
		throw new Error(E_SERIAL_NETWORK);
	}

	return async function serialFetch(value: unknown): Promise<SerialFetchResult> {
		const call = parseSerialFetch(value);
		if (!call) throw new Error(E_SERIAL_REFUSED);
		if (inFlight >= MAX_IN_FLIGHT) throw new Error(E_SERIAL_BUSY);
		inFlight++;
		const abort = new AbortController();
		const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
		try {
			return await Promise.race([run(call, abort.signal), rejectOnAbort(abort.signal)]);
		} finally {
			clearTimeout(timer);
			abort.abort();
			inFlight--;
		}
	};
}
