import { isIP } from "node:net";

/**
 * Set by the server entry from the trusted proxy header and dropped from every
 * incoming request first, so a client can never send it. better-auth reads it.
 */
export const CLIENT_ADDRESS_HEADER = "x-lesefluss-client-address";

const DEFAULT_HEADER = "x-forwarded-for";
const DEFAULT_HOPS = 1;

export interface ClientAddressConfig {
	header: string;
	/** Which entry of the header, counted from the right: 1 is the one the nearest proxy appended. */
	hops: number;
}

export function readClientAddressConfig(env: NodeJS.ProcessEnv = process.env): ClientAddressConfig {
	const header = env.LESEFLUSS_CLIENT_IP_HEADER?.trim().toLowerCase() || DEFAULT_HEADER;
	const hops = Number(env.LESEFLUSS_TRUSTED_PROXY_HOPS?.trim() || DEFAULT_HOPS);
	return { header, hops: Number.isInteger(hops) && hops >= 1 ? hops : DEFAULT_HOPS };
}

// The leftmost entries of a forwarded chain are whatever the client sent; only
// the entries our own proxies appended, counted from the right, are trustworthy.
export function resolveClientAddress(
	headers: Headers,
	config: ClientAddressConfig = readClientAddressConfig(),
): string | null {
	const value = headers.get(config.header);
	if (!value) return null;
	const entries = value
		.split(",")
		.map((entry) => entry.trim())
		.filter(Boolean);
	const entry = entries[entries.length - config.hops];
	return entry && !entry.includes("%") && isIP(entry) ? entry.toLowerCase() : null;
}

export function withClientAddress(request: Request, config?: ClientAddressConfig): Request {
	request.headers.delete(CLIENT_ADDRESS_HEADER);
	const address = resolveClientAddress(request.headers, config);
	if (address) request.headers.set(CLIENT_ADDRESS_HEADER, address);
	return request;
}

export function hasClientAddress(headers: Headers | undefined): boolean {
	return !!headers?.get(CLIENT_ADDRESS_HEADER);
}

const MAPPED_IPV4 = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/;

/**
 * Limiter key for an address. One IPv6 subscriber usually holds a whole /64,
 * so an IPv6 address counts as its /64 or it could pick a fresh key per request.
 */
export function addressBucket(address: string): string {
	if (isIP(address) !== 6) return address;
	const canonical = new URL(`http://[${address}]`).hostname.slice(1, -1);
	const mapped = MAPPED_IPV4.exec(canonical);
	if (mapped) {
		const [high, low] = [mapped[1], mapped[2]].map((group) => Number.parseInt(group ?? "0", 16));
		return [high >> 8, high & 255, low >> 8, low & 255].join(".");
	}
	const [head = "", tail] = canonical.split("::");
	const left = head ? head.split(":") : [];
	const right = tail ? tail.split(":") : [];
	const groups = [...left, ...Array(8 - left.length - right.length).fill("0"), ...right];
	return `${groups.slice(0, 4).join(":")}::/64`;
}

export function forwardWithClientAddress(
	fetch: (request: Request) => Response | Promise<Response>,
	config?: ClientAddressConfig,
): (request: Request) => Response | Promise<Response> {
	return (request) => fetch(withClientAddress(request, config));
}
