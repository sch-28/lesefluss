// @vitest-environment node
//
// better-auth's limiter keys on the address the server entry takes from the
// trusted proxy hop. Without a trusted address every client would share one
// bucket per path, so sign-in falls back to per-account limits.
// Skipped when DATABASE_URL is unset.
import { randomInt, randomUUID } from "node:crypto";
import { describe, expect, test } from "vitest";
import { CLIENT_ADDRESS_HEADER, withClientAddress } from "./client-address";

const hasDb = Boolean(process.env.DATABASE_URL);

// `~/lib/auth` reads these at import time; none of them is exercised here.
process.env.BETTER_AUTH_SECRET ??= "test-secret";
process.env.BETTER_AUTH_URL ??= "https://lesefluss.test";
process.env.GOOGLE_CLIENT_ID ??= "test";
process.env.GOOGLE_CLIENT_SECRET ??= "test";
process.env.DISCORD_CLIENT_ID ??= "test";
process.env.DISCORD_CLIENT_SECRET ??= "test";
process.env.RESEND_API_KEY ??= "test";

describe.skipIf(!hasDb)("auth rate limit per client address", async () => {
	const { auth } = await import("./auth");
	const base = process.env.BETTER_AUTH_URL as string;

	const signIn = (headers: Record<string, string>, email = "nobody@example.com") =>
		auth.handler(
			withClientAddress(
				new Request(`${base}/api/auth/sign-in/email`, {
					method: "POST",
					headers: { "content-type": "application/json", origin: base, ...headers },
					body: JSON.stringify({ email, password: "wrong-password" }),
				}),
			),
		);
	const someAddress = () => `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`;
	const twoAddresses = () => {
		const first = someAddress();
		let second = someAddress();
		while (second === first) second = someAddress();
		return [first, second] as const;
	};

	test("one address is throttled, another one is not", async () => {
		const [first, second] = twoAddresses();
		for (let i = 0; i < 3; i++) {
			expect((await signIn({ "x-forwarded-for": first })).status).not.toBe(429);
		}
		expect((await signIn({ "x-forwarded-for": first })).status).toBe(429);
		expect((await signIn({ "x-forwarded-for": second })).status).not.toBe(429);
	});

	test("a throttled client cannot move to another bucket with its own headers", async () => {
		const [proxySaw, spoofed] = twoAddresses();
		for (let i = 0; i < 3; i++) {
			await signIn({ "x-forwarded-for": proxySaw });
		}
		const dodges: Record<string, string>[] = [
			{ "x-forwarded-for": `${spoofed}, ${proxySaw}` },
			{ "x-forwarded-for": proxySaw, [CLIENT_ADDRESS_HEADER]: spoofed },
			{ "x-forwarded-for": proxySaw, "cf-connecting-ip": spoofed, "x-real-ip": spoofed },
		];
		for (const headers of dodges) {
			expect((await signIn(headers)).status).toBe(429);
		}
	});

	test("without a trusted address one client cannot lock sign-in for everyone", async () => {
		const hammered = `${randomUUID()}@example.com`;
		for (let i = 0; i < 80; i++) await signIn({}, hammered);
		for (let i = 0; i < 5; i++) {
			expect((await signIn({}, `${randomUUID()}@example.com`)).status).not.toBe(429);
		}
	});

	test("without a trusted address sign-in is still limited per account", async () => {
		const email = `${randomUUID()}@example.com`;
		const statuses: number[] = [];
		for (let i = 0; i < 11; i++) statuses.push((await signIn({}, email)).status);
		expect(statuses.slice(0, 10)).not.toContain(429);
		expect(statuses[10]).toBe(429);
		expect((await signIn({}, `${randomUUID()}@example.com`)).status).not.toBe(429);
	});
});
