import { isIP } from "node:net";

const MAPPED_IPV4 = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/;

/**
 * The address our own proxy appended to X-Forwarded-For, the rightmost entry: everything left of
 * it is whatever the client sent. Null without a valid one. Same rule as apps/web client-address.ts.
 */
export function proxiedAddress(forwardedFor: string | undefined): string | null {
	const entry = forwardedFor?.split(",").at(-1)?.trim();
	return entry && !entry.includes("%") && isIP(entry) ? entry.toLowerCase() : null;
}

/** One IPv6 subscriber usually holds a whole /64, so an IPv6 address counts as its /64. */
export function addressBucket(address: string): string {
	if (isIP(address) !== 6 || address.includes("%")) return address;
	const canonical = new URL(`http://[${address}]`).hostname.slice(1, -1);
	const mapped = MAPPED_IPV4.exec(canonical);
	if (mapped) {
		const [high = 0, low = 0] = [mapped[1], mapped[2]].map((g) => Number.parseInt(g ?? "0", 16));
		return [high >> 8, high & 255, low >> 8, low & 255].join(".");
	}
	const [head = "", tail] = canonical.split("::");
	const left = head ? head.split(":") : [];
	const right = tail ? tail.split(":") : [];
	const groups = [...left, ...Array(8 - left.length - right.length).fill("0"), ...right];
	return `${groups.slice(0, 4).join(":")}::/64`;
}
