import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import http from "node:http";
import https from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { Readable } from "node:stream";

export type ResolveAll = (hostname: string, family: number) => Promise<LookupAddress[]>;

const systemResolve: ResolveAll = (hostname, family) =>
	new Promise((resolve, reject) =>
		dnsLookup(hostname, { all: true, family, verbatim: true }, (err, addresses) =>
			err ? reject(err) : resolve(addresses),
		),
	);

/** A writer's body as bytes; undefined for a kind the connector code never sends. */
function bodyBytes(body: RequestInit["body"]): Buffer | null | undefined {
	if (body === null || body === undefined) return null;
	if (typeof body === "string") return Buffer.from(body, "utf8");
	if (body instanceof Uint8Array) return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
	return undefined;
}

const NO_BODY = new Set([101, 103, 204, 205, 304]);

/**
 * A fetch for connector requests whose socket only connects to an address that
 * passed `allowed`, checked on the answer the connection really uses. A name
 * checked first and fetched after resolves twice, which a DNS server that changes
 * its answer in between (rebinding) slips past. No redirect is followed.
 */
export function createCheckedFetch(
	allowed: (address: string) => boolean,
	resolveAll: ResolveAll = systemResolve,
): typeof fetch {
	const lookup: LookupFunction = (hostname, options, callback) => {
		resolveAll(hostname, options.family === 4 || options.family === 6 ? options.family : 0).then(
			(addresses) => {
				if (addresses.length === 0 || !addresses.every((a) => allowed(a.address))) {
					callback(Object.assign(new Error("refused address"), { code: "EREFUSED" }), "", 0);
				} else if (options.all) {
					callback(null, addresses);
				} else {
					callback(null, addresses[0].address, addresses[0].family);
				}
			},
			(err: NodeJS.ErrnoException) => callback(err, "", 0),
		);
	};

	return (input, init) =>
		new Promise<Response>((resolve, reject) => {
			const url = new URL(input instanceof Request ? input.url : String(input));
			const client = url.protocol === "https:" ? https : url.protocol === "http:" ? http : null;
			const literal = url.hostname.replace(/^\[(.*)\]$/, "$1");
			if (!client || (isIP(literal) !== 0 && !allowed(literal))) {
				reject(new TypeError("refused address"));
				return;
			}
			const method = init?.method ?? "GET";
			const body = bodyBytes(init?.body);
			if (body === undefined) {
				reject(new TypeError("unsupported body"));
				return;
			}
			const headers = Object.fromEntries(new Headers(init?.headers).entries());
			if (body) headers["content-length"] = String(body.byteLength);
			const req = client.request(url, {
				method,
				headers,
				lookup,
				signal: init?.signal ?? undefined,
			});
			req.on("error", reject);
			req.on("response", (res) => {
				const headers = new Headers();
				for (let i = 0; i + 1 < res.rawHeaders.length; i += 2) {
					headers.append(res.rawHeaders[i], res.rawHeaders[i + 1]);
				}
				const status = res.statusCode ?? 0;
				const bodyless = method === "HEAD" || NO_BODY.has(status);
				if (bodyless) res.resume();
				try {
					resolve(
						new Response(bodyless ? null : (Readable.toWeb(res) as ReadableStream<Uint8Array>), {
							status,
							statusText: res.statusMessage,
							headers,
						}),
					);
				} catch (err) {
					res.destroy();
					reject(err);
				}
			});
			req.end(body ?? undefined);
		});
}
