// @vitest-environment node
import { describe, expect, test } from "vitest";
import {
	addressBucket,
	CLIENT_ADDRESS_HEADER,
	forwardWithClientAddress,
	readClientAddressConfig,
	resolveClientAddress,
	withClientAddress,
} from "./client-address";

const xff = { header: "x-forwarded-for", hops: 1 };
const headers = (init: Record<string, string>) => new Headers(init);

describe("resolveClientAddress", () => {
	test("takes the entry the proxy appended, not the one the client sent", () => {
		expect(resolveClientAddress(headers({ "x-forwarded-for": "1.2.3.4, 203.0.113.7" }), xff)).toBe(
			"203.0.113.7",
		);
	});

	test("a lone entry is the proxy's own", () => {
		expect(resolveClientAddress(headers({ "x-forwarded-for": "203.0.113.7" }), xff)).toBe(
			"203.0.113.7",
		);
	});

	test("counts hops from the right for a chain of trusted proxies", () => {
		const chain = headers({ "x-forwarded-for": "6.6.6.6, 203.0.113.7, 10.0.0.2" });
		expect(resolveClientAddress(chain, { header: "x-forwarded-for", hops: 2 })).toBe("203.0.113.7");
	});

	test("a chain shorter than the hop count has no trustworthy address", () => {
		expect(
			resolveClientAddress(headers({ "x-forwarded-for": "203.0.113.7" }), {
				header: "x-forwarded-for",
				hops: 2,
			}),
		).toBeNull();
	});

	test("refuses entries that are not an address", () => {
		for (const value of ["", " , ", "unknown", "203.0.113.7:443", "fe80::1%eth0", "a.b.c.d"]) {
			expect(resolveClientAddress(headers({ "x-forwarded-for": value }), xff)).toBeNull();
		}
	});

	test("ignores cf-connecting-ip unless it is the configured header", () => {
		const request = headers({ "cf-connecting-ip": "198.51.100.1" });
		expect(resolveClientAddress(request, xff)).toBeNull();
		expect(resolveClientAddress(request, { header: "cf-connecting-ip", hops: 1 })).toBe(
			"198.51.100.1",
		);
	});

	test("reads IPv6 entries", () => {
		expect(resolveClientAddress(headers({ "x-forwarded-for": "1.1.1.1, 2001:DB8::1" }), xff)).toBe(
			"2001:db8::1",
		);
	});
});

describe("readClientAddressConfig", () => {
	test("defaults to the rightmost x-forwarded-for entry", () => {
		expect(readClientAddressConfig({})).toEqual({ header: "x-forwarded-for", hops: 1 });
		expect(
			readClientAddressConfig({
				LESEFLUSS_CLIENT_IP_HEADER: " ",
				LESEFLUSS_TRUSTED_PROXY_HOPS: "",
			}),
		).toEqual({ header: "x-forwarded-for", hops: 1 });
	});

	test("reads the header and hop count from env", () => {
		expect(
			readClientAddressConfig({
				LESEFLUSS_CLIENT_IP_HEADER: " CF-Connecting-IP ",
				LESEFLUSS_TRUSTED_PROXY_HOPS: "2",
			}),
		).toEqual({ header: "cf-connecting-ip", hops: 2 });
	});

	test("an unusable hop count falls back to one", () => {
		for (const hops of ["0", "-1", "1.5", "two", "", " "]) {
			expect(readClientAddressConfig({ LESEFLUSS_TRUSTED_PROXY_HOPS: hops }).hops).toBe(1);
		}
	});
});

describe("withClientAddress", () => {
	test("sets the trusted address for better-auth", () => {
		const request = new Request("http://app/", {
			headers: { "x-forwarded-for": "6.6.6.6, 203.0.113.7" },
		});
		expect(withClientAddress(request, xff).headers.get(CLIENT_ADDRESS_HEADER)).toBe("203.0.113.7");
	});

	test("drops a copy the client sent, with or without a forwarded address", () => {
		const spoofed = new Request("http://app/", {
			headers: { [CLIENT_ADDRESS_HEADER]: "6.6.6.6", "x-forwarded-for": "203.0.113.7" },
		});
		expect(withClientAddress(spoofed, xff).headers.get(CLIENT_ADDRESS_HEADER)).toBe("203.0.113.7");
		const bare = new Request("http://app/", { headers: { [CLIENT_ADDRESS_HEADER]: "6.6.6.6" } });
		expect(withClientAddress(bare, xff).headers.get(CLIENT_ADDRESS_HEADER)).toBeNull();
	});
});

describe("forwardWithClientAddress", () => {
	test("hands the handler the trusted address in place of the client's copy", async () => {
		const seen: (string | null)[] = [];
		const fetch = forwardWithClientAddress((request) => {
			seen.push(request.headers.get(CLIENT_ADDRESS_HEADER));
			return new Response("ok");
		}, xff);
		await fetch(
			new Request("http://app/", {
				headers: { [CLIENT_ADDRESS_HEADER]: "6.6.6.6", "x-forwarded-for": "6.6.6.6, 203.0.113.7" },
			}),
		);
		await fetch(new Request("http://app/", { headers: { [CLIENT_ADDRESS_HEADER]: "6.6.6.6" } }));
		expect(seen).toEqual(["203.0.113.7", null]);
	});
});

describe("addressBucket", () => {
	test("an IPv4 address is its own bucket", () => {
		expect(addressBucket("203.0.113.7")).toBe("203.0.113.7");
		expect(addressBucket("::ffff:203.0.113.7")).toBe("203.0.113.7");
		expect(addressBucket("::ffff:cb00:7107")).toBe("203.0.113.7");
		expect(addressBucket("0:0:0:0:0:FFFF:cb00:7108")).toBe("203.0.113.8");
	});

	test("IPv6 addresses of one /64 share a bucket", () => {
		expect(addressBucket("2001:db8:1:2::1")).toBe("2001:db8:1:2::/64");
		expect(addressBucket("2001:db8:1:2:aaaa:bbbb:cccc:dddd")).toBe("2001:db8:1:2::/64");
		expect(addressBucket("2001:db8::1")).toBe("2001:db8:0:0::/64");
		expect(addressBucket("2001:db8:1:3::1")).not.toBe(addressBucket("2001:db8:1:2::1"));
	});
});
