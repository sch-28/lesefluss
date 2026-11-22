import { addressBucket, resolveClientAddress } from "./client-address";

interface Bucket {
	count: number;
	resetAt: number;
}

const buckets = new Map<string, Bucket>();
let callsSinceSweep = 0;
const SWEEP_EVERY = 500;

export interface RateLimitOptions {
	max: number;
	windowMs: number;
}

export interface RateLimitResult {
	ok: boolean;
	retryAfter?: number;
}

export function checkLimit(key: string, { max, windowMs }: RateLimitOptions): RateLimitResult {
	const now = Date.now();

	if (++callsSinceSweep >= SWEEP_EVERY) {
		callsSinceSweep = 0;
		for (const [k, b] of buckets) {
			if (b.resetAt <= now) buckets.delete(k);
		}
	}

	const bucket = buckets.get(key);

	if (!bucket || bucket.resetAt <= now) {
		buckets.set(key, { count: 1, resetAt: now + windowMs });
		return { ok: true };
	}

	if (bucket.count >= max) {
		return { ok: false, retryAfter: Math.ceil((bucket.resetAt - now) / 1000) };
	}

	bucket.count += 1;
	return { ok: true };
}

/** Retry-after seconds when the key is over its limit, else null; counts nothing. */
export function limitReached(key: string, { max }: Pick<RateLimitOptions, "max">): number | null {
	const now = Date.now();
	const bucket = buckets.get(key);
	if (!bucket || bucket.resetAt <= now || bucket.count < max) return null;
	return Math.ceil((bucket.resetAt - now) / 1000);
}

let unaddressedWarned = false;

/**
 * Rate-limit bucket key for a request: the address the trusted proxy saw
 * (lib/client-address.ts). Without one every client shares the "unknown"
 * bucket, which is why a missing address is logged.
 */
export function getClientKey(request: Request): string {
	const address = resolveClientAddress(request.headers);
	if (address) return addressBucket(address);
	if (!unaddressedWarned) {
		unaddressedWarned = true;
		console.warn(
			"[rate-limit] request without a trusted client address; check LESEFLUSS_CLIENT_IP_HEADER and the proxy",
		);
	}
	return "unknown";
}
