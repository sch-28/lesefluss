// @vitest-environment node
//
// Email sign-up through better-auth's own handler against a real Postgres
// database: the account cannot sign in until the emailed link verifies it.
// Skipped when DATABASE_URL is unset.
import { randomInt, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, test, vi } from "vitest";
import { withClientAddress } from "./client-address";

const hasDb = Boolean(process.env.DATABASE_URL);

process.env.BETTER_AUTH_SECRET ??= "test-secret";
process.env.BETTER_AUTH_URL ??= "https://lesefluss.test";
process.env.GOOGLE_CLIENT_ID ??= "test";
process.env.GOOGLE_CLIENT_SECRET ??= "test";
process.env.DISCORD_CLIENT_ID ??= "test";
process.env.DISCORD_CLIENT_SECRET ??= "test";
process.env.RESEND_API_KEY ??= "test";

const sentLinks = vi.hoisted(() => [] as string[]);
vi.mock("~/lib/mailer", () => ({
	sendMail: vi.fn(async ({ html }: { html: string }) => {
		sentLinks.push(html);
	}),
	verificationEmail: (url: string) => ({ subject: "verify", html: url }),
	passwordResetEmail: (url: string) => ({ subject: "reset", html: url }),
}));

describe.skipIf(!hasDb)("email sign-up", async () => {
	const { auth } = await import("./auth");
	const { db } = await import("~/db");
	const { user } = await import("~/db/auth-schema");

	const base = process.env.BETTER_AUTH_URL as string;
	const email = `test-signup-${randomUUID().slice(0, 8)}@example.com`;
	const password = "a-long-enough-password";
	const address = `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`;
	const post = (path: string, body: unknown) =>
		auth.handler(
			withClientAddress(
				new Request(`${base}/api/auth${path}`, {
					method: "POST",
					headers: { "content-type": "application/json", origin: base, "x-forwarded-for": address },
					body: JSON.stringify(body),
				}),
			),
		);
	const storedUser = async () =>
		(
			await db.select({ emailVerified: user.emailVerified }).from(user).where(eq(user.email, email))
		)[0];

	afterAll(async () => {
		await db.delete(user).where(eq(user.email, email));
	});

	test("signs up unverified, verifies by the mailed link, then signs in", async () => {
		expect((await post("/sign-up/email", { email, password, name: "Sign Up" })).status).toBe(200);
		expect(await storedUser()).toEqual({ emailVerified: false });
		expect((await post("/sign-in/email", { email, password })).status).toBe(403);

		const link = sentLinks.at(-1);
		expect(link).toContain("/api/auth/verify-email?token=");
		const verified = await auth.handler(
			withClientAddress(new Request(link as string, { headers: { "x-forwarded-for": address } })),
		);
		expect(verified.status).toBeLessThan(400);
		expect(await storedUser()).toEqual({ emailVerified: true });

		const signIn = await post("/sign-in/email", { email, password });
		expect(signIn.status).toBe(200);
		expect(signIn.headers.get("set-cookie")).toContain("session_token");
	});
});
