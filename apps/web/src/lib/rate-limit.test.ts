import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { rateLimited } from "~/lib/social/http";
import { checkLimit, getClientKey, limitReached } from "./rate-limit";

const limit = { max: 2, windowMs: 10_000 };

describe("checkLimit", () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	test("allows max calls per window, then refuses until the window ends", () => {
		const key = randomUUID();
		expect(checkLimit(key, limit)).toEqual({ ok: true });
		expect(checkLimit(key, limit)).toEqual({ ok: true });
		expect(checkLimit(key, limit)).toEqual({ ok: false, retryAfter: 10 });
		vi.advanceTimersByTime(7_500);
		expect(checkLimit(key, limit)).toEqual({ ok: false, retryAfter: 3 });
		vi.advanceTimersByTime(2_500);
		expect(checkLimit(key, limit)).toEqual({ ok: true });
	});

	test("keys are counted separately", () => {
		const a = randomUUID();
		checkLimit(a, limit);
		checkLimit(a, limit);
		expect(checkLimit(a, limit).ok).toBe(false);
		expect(checkLimit(randomUUID(), limit).ok).toBe(true);
	});
});

describe("limitReached", () => {
	test("reports a full bucket without counting", () => {
		const key = randomUUID();
		const opts = { max: 2, windowMs: 10_000 };
		expect(limitReached(key, opts)).toBeNull();
		checkLimit(key, opts);
		expect(limitReached(key, opts)).toBeNull();
		checkLimit(key, opts);
		expect(limitReached(key, opts)).toBeGreaterThan(0);
		expect(limitReached(randomUUID(), opts)).toBeNull();
	});
});

describe("rateLimited", () => {
	test("returns null while allowed, then a 429 with Retry-After", async () => {
		const key = randomUUID();
		expect(rateLimited(key, limit)).toBeNull();
		expect(rateLimited(key, limit)).toBeNull();
		const res = rateLimited(key, limit);
		expect(res?.status).toBe(429);
		expect(res?.headers.get("Retry-After")).toBe("10");
		expect(await res?.json()).toMatchObject({ reason: "rate_limited" });
	});
});

describe("getClientKey", () => {
	const request = (headers: Record<string, string>) => new Request("http://app/", { headers });
	beforeEach(() => {
		vi.stubEnv("LESEFLUSS_CLIENT_IP_HEADER", "");
		vi.stubEnv("LESEFLUSS_TRUSTED_PROXY_HOPS", "");
	});
	afterEach(() => {
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
	});

	test("keys on the address the proxy appended, so a client cannot pick its bucket", () => {
		expect(getClientKey(request({ "x-forwarded-for": "203.0.113.7" }))).toBe("203.0.113.7");
		expect(getClientKey(request({ "x-forwarded-for": "6.6.6.6, 203.0.113.7" }))).toBe(
			"203.0.113.7",
		);
	});

	test("two clients behind the proxy get separate keys", () => {
		expect(getClientKey(request({ "x-forwarded-for": "203.0.113.7" }))).not.toBe(
			getClientKey(request({ "x-forwarded-for": "198.51.100.2" })),
		);
	});

	test("ignores cf-connecting-ip by default and falls back to the shared key, warning once", () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		expect(getClientKey(request({ "cf-connecting-ip": "203.0.113.7" }))).toBe("unknown");
		expect(getClientKey(request({}))).toBe("unknown");
		expect(warn).toHaveBeenCalledTimes(1);
	});

	test("follows the header and hop count set in env", () => {
		vi.stubEnv("LESEFLUSS_CLIENT_IP_HEADER", "x-real-ip");
		expect(getClientKey(request({ "x-real-ip": "198.51.100.2" }))).toBe("198.51.100.2");
		vi.stubEnv("LESEFLUSS_CLIENT_IP_HEADER", "");
		vi.stubEnv("LESEFLUSS_TRUSTED_PROXY_HOPS", "2");
		expect(getClientKey(request({ "x-forwarded-for": "6.6.6.6, 203.0.113.7, 10.0.0.2" }))).toBe(
			"203.0.113.7",
		);
	});
});
