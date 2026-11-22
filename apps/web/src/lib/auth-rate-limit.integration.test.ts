// @vitest-environment node
//
// better-auth's limiter keys on the address Cloudflare sends. Without a
// trusted address every client shares one bucket per path, so a broken
// ipAddressHeaders would throttle all users together. Skipped when
// DATABASE_URL is unset.
import { randomInt } from "node:crypto";
import { describe, expect, test } from "vitest";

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

	const signIn = (headers: Record<string, string>) =>
		auth.handler(
			new Request(`${base}/api/auth/sign-in/email`, {
				method: "POST",
				headers: { "content-type": "application/json", origin: base, ...headers },
				body: JSON.stringify({ email: "nobody@example.com", password: "wrong-password" }),
			}),
		);
	const someAddress = () => `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`;

	test("one address is throttled, another one is not", async () => {
		const first = someAddress();
		let second = someAddress();
		while (second === first) second = someAddress();

		for (let i = 0; i < 3; i++) {
			expect((await signIn({ "cf-connecting-ip": first })).status).not.toBe(429);
		}
		expect((await signIn({ "cf-connecting-ip": first })).status).toBe(429);
		expect((await signIn({ "cf-connecting-ip": second })).status).not.toBe(429);
	});
});
